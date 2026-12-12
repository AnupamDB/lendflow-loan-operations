package com.digitalloan.application.workflow;

import com.digitalloan.application.domain.ApplicationDocumentWorkflowState;
import com.digitalloan.application.domain.ApplicationDocumentWorkflowStateRepository;
import com.digitalloan.application.domain.ApplicationStatus;
import com.digitalloan.application.domain.ApplicationUpdate;
import com.digitalloan.application.domain.ApplicationUpdateRepository;
import com.digitalloan.application.domain.LoanApplication;
import com.digitalloan.application.domain.LoanApplicationRepository;
import com.digitalloan.events.DocumentWorkflowChangedEvent;
import com.digitalloan.events.WorkflowEventTopics;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Service
public class ApplicationDocumentWorkflowService {
    private static final Set<String> DOCUMENT_TYPES = Set.of(
        "PAN", "IDENTITY_ADDRESS", "BANK_STATEMENTS", "SALARY_SLIPS", "EMPLOYMENT_PROOF",
        "INCOME_PROOF", "PROPERTY_DOCUMENTS", "PROPERTY_VALUATION", "BUSINESS_REGISTRATION",
        "GST_RETURNS", "FINANCIAL_STATEMENTS"
    );
    private static final Set<String> DOCUMENT_STATUSES = Set.of("RECEIVED", "APPROVED", "NEEDS_REUPLOAD", "REJECTED");

    private final LoanApplicationRepository applicationRepository;
    private final ApplicationDocumentWorkflowStateRepository documentStateRepository;
    private final ApplicationUpdateRepository updateRepository;

    public ApplicationDocumentWorkflowService(
        LoanApplicationRepository applicationRepository,
        ApplicationDocumentWorkflowStateRepository documentStateRepository,
        ApplicationUpdateRepository updateRepository
    ) {
        this.applicationRepository = applicationRepository;
        this.documentStateRepository = documentStateRepository;
        this.updateRepository = updateRepository;
    }

    @Transactional
    public void apply(DocumentWorkflowChangedEvent event) {
        validate(event);
        LoanApplication application = applicationRepository.findByIdForUpdate(event.applicationId())
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Application not found for document workflow event"));
        List<ApplicationDocumentWorkflowState> changedStates = mergeDocumentStates(event);
        if (!changedStates.isEmpty()) {
            documentStateRepository.saveAll(changedStates);
            documentStateRepository.flush();
        }

        List<ApplicationDocumentWorkflowState> currentStates =
            documentStateRepository.findByApplicationIdOrderByDocumentIdAsc(event.applicationId());
        String currentState = workflowStateSignature(application, currentStates);
        String previousState = application.getWorkflowDocumentState();
        if (previousState == null) previousState = workflowStateSignature(application, List.of());

        application.setWorkflowDocumentState(currentState);
        if (currentState.equals(previousState)) {
            applicationRepository.save(application);
            return;
        }

        if (event.bootstrapSnapshot() && application.isManualStatusOverride()) {
            applicationRepository.save(application);
            return;
        }

        if (application.getStatus() == ApplicationStatus.APPROVED || application.getStatus() == ApplicationStatus.REJECTED) {
            application.setUpdatedAt(Instant.now());
            applicationRepository.save(application);
            return;
        }

        List<String> required = requiredDocuments(application);
        boolean allApproved = required.stream().allMatch(type -> {
            List<ApplicationDocumentWorkflowState> matching = statesOfType(currentStates, type);
            return !matching.isEmpty() && matching.stream().allMatch(state -> "APPROVED".equals(state.getStatus()));
        });
        List<String> actionTypes = required.stream()
            .filter(type -> statesOfType(currentStates, type).stream()
                .anyMatch(state -> "NEEDS_REUPLOAD".equals(state.getStatus()) || "REJECTED".equals(state.getStatus())))
            .toList();

        ApplicationStatus nextStatus = allApproved ? ApplicationStatus.UNDER_REVIEW : ApplicationStatus.DOCUMENTS_PENDING;
        boolean nextActionRequired = !actionTypes.isEmpty();
        String nextMessage;
        if (nextActionRequired) {
            String labels = actionTypes.stream()
                .map(type -> type.replace('_', ' ').toLowerCase())
                .collect(java.util.stream.Collectors.joining(", "));
            nextMessage = "Action required: review or replace " + labels + ".";
        } else if (allApproved) {
            nextMessage = "All required documents are approved. The application is ready for loan review.";
        } else {
            nextMessage = "Waiting for all required documents to be uploaded and approved.";
        }

        boolean correctionReleased = !event.bootstrapSnapshot() && application.isManualStatusOverride();
        application.setManualStatusOverride(false);
        application.setStatus(nextStatus);
        application.setStatusMessage(nextMessage);
        application.setActionRequired(nextActionRequired);
        application.setUpdatedAt(Instant.now());
        LoanApplication saved = applicationRepository.save(application);

        String updateMessage = correctionReleased
            ? "Automatic tracking resumed after a document change. " + nextMessage
            : nextMessage;
        updateRepository.save(new ApplicationUpdate(
            saved.getId(),
            saved.getStatus(),
            updateMessage,
            saved.isActionRequired(),
            "AUTOMATIC"
        ));
    }

    private List<ApplicationDocumentWorkflowState> mergeDocumentStates(DocumentWorkflowChangedEvent event) {
        List<ApplicationDocumentWorkflowState> changed = new ArrayList<>();
        Set<UUID> seenDocumentIds = new HashSet<>();
        for (DocumentWorkflowChangedEvent.DocumentWorkflowItem item : event.documents()) {
            if (item.documentId() == null || !seenDocumentIds.add(item.documentId())) {
                throw new IllegalArgumentException("Workflow event contains a missing or duplicate document ID.");
            }
            if (!DOCUMENT_TYPES.contains(item.documentType()) || !DOCUMENT_STATUSES.contains(item.status()) || item.version() < 1) {
                throw new IllegalArgumentException("Workflow event contains an unsupported document type, status, or version.");
            }

            var existing = documentStateRepository.findByApplicationIdAndDocumentId(event.applicationId(), item.documentId());
            if (existing.isEmpty()) {
                changed.add(new ApplicationDocumentWorkflowState(
                    event.applicationId(),
                    item.documentId(),
                    item.documentType(),
                    item.status(),
                    item.version()
                ));
            } else {
                ApplicationDocumentWorkflowState state = existing.get();
                if (item.version() < state.getDocumentVersion()) continue;
                if (item.version() == state.getDocumentVersion()) {
                    if (!item.documentType().equals(state.getDocumentType()) || !item.status().equals(state.getStatus())) {
                        throw new IllegalArgumentException("Workflow event conflicts with the stored document version.");
                    }
                    continue;
                }
                state.apply(item.documentType(), item.status(), item.version());
                changed.add(state);
            }
        }
        return changed;
    }

    private void validate(DocumentWorkflowChangedEvent event) {
        if (event == null
            || event.schemaVersion() != WorkflowEventTopics.SCHEMA_VERSION
            || event.eventId() < 1
            || event.applicationId() == null
            || event.occurredAt() == null
            || event.documents() == null
            || event.documents().size() > 100) {
            throw new IllegalArgumentException("Document workflow event envelope is invalid or unsupported.");
        }
    }

    private String workflowStateSignature(LoanApplication application, List<ApplicationDocumentWorkflowState> states) {
        String value = requiredDocuments(application).stream()
            .map(type -> {
                String documents = statesOfType(states, type).stream()
                    .sorted(Comparator.comparing(state -> state.getDocumentId().toString()))
                    .map(state -> state.getDocumentId() + ":" + state.getStatus())
                    .collect(java.util.stream.Collectors.joining(","));
                return type + "=" + (documents.isEmpty() ? "MISSING" : documents);
            })
            .collect(java.util.stream.Collectors.joining(";"));
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 is unavailable.", error);
        }
    }

    private List<ApplicationDocumentWorkflowState> statesOfType(List<ApplicationDocumentWorkflowState> states, String type) {
        return states.stream().filter(state -> type.equals(state.getDocumentType())).toList();
    }

    private List<String> requiredDocuments(LoanApplication application) {
        List<String> required = new ArrayList<>(List.of("PAN", "IDENTITY_ADDRESS", "BANK_STATEMENTS"));
        switch (application.getLoanType()) {
            case PERSONAL -> required.addAll(List.of("SALARY_SLIPS", "EMPLOYMENT_PROOF"));
            case HOME -> required.addAll(List.of("INCOME_PROOF", "PROPERTY_DOCUMENTS"));
            case BUSINESS -> required.addAll(List.of("BUSINESS_REGISTRATION", "FINANCIAL_STATEMENTS"));
        }
        return required;
    }
}
