package com.digitalloan.application.api;

import com.digitalloan.application.domain.ApplicationStatus;
import com.digitalloan.application.domain.ApplicationUpdate;
import com.digitalloan.application.domain.ApplicationUpdateRepository;
import com.digitalloan.application.domain.LoanApplication;
import com.digitalloan.application.domain.LoanApplicationRepository;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.time.Instant;

@RestController
@RequestMapping("/api/applications")
@CrossOrigin(origins = "*")
public class LoanApplicationController {
    private final LoanApplicationRepository repository;
    private final ApplicationUpdateRepository updateRepository;

    public LoanApplicationController(LoanApplicationRepository repository, ApplicationUpdateRepository updateRepository) {
        this.repository = repository;
        this.updateRepository = updateRepository;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public LoanApplication create(@Valid @RequestBody CreateApplicationRequest request) {
        LoanApplication application = new LoanApplication();
        application.setLoanType(request.loanType());
        application.setApplicantName(request.applicantName());
        application.setRequestedAmount(request.requestedAmount());
        application.setTenureMonths(request.tenureMonths());
        application.setLoanPurpose(request.loanPurpose());
        application.setMonthlyIncome(request.monthlyIncome());
        application.setEmploymentType(request.employmentType());
        application.setPropertyAddress(request.propertyAddress());
        application.setPropertyValue(request.propertyValue());
        application.setBusinessName(request.businessName());
        application.setGstNumber(request.gstNumber());
        application.setStatus(ApplicationStatus.DOCUMENTS_PENDING);
        application.setStatusMessage("Upload the requested documents to continue.");
        LoanApplication saved = repository.save(application);
        updateRepository.save(new ApplicationUpdate(saved.getId(), saved.getStatus(), saved.getStatusMessage(), false, "SYSTEM"));
        return saved;
    }

    @GetMapping
    public List<LoanApplication> list() {
        return repository.findAll();
    }

    @GetMapping("/{id}")
    public LoanApplication get(@PathVariable UUID id) {
        return repository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Application not found"));
    }

    @GetMapping("/{id}/updates")
    public List<ApplicationUpdate> updates(@PathVariable UUID id) {
        get(id);
        return updateRepository.findByApplicationIdOrderByCreatedAtDesc(id);
    }

    @PutMapping("/{id}/status")
    @Transactional
    public LoanApplication updateStatus(
        @PathVariable UUID id,
        @RequestParam ApplicationStatus status,
        @RequestParam(required = false) @Size(max = 1000) String message,
        @RequestParam(defaultValue = "false") boolean actionRequired
    ) {
        LoanApplication application = get(id);
        application.setStatus(status);
        application.setStatusMessage(message);
        application.setActionRequired(actionRequired);
        application.setManualStatusOverride(true);
        application.setUpdatedAt(Instant.now());
        LoanApplication saved = repository.save(application);
        updateRepository.save(new ApplicationUpdate(saved.getId(), saved.getStatus(), saved.getStatusMessage(), saved.isActionRequired()));
        return saved;
    }

    @PostMapping("/{id}/document-workflow")
    @Transactional
    public LoanApplication synchronizeDocumentWorkflow(
        @PathVariable UUID id,
        @Valid @RequestBody DocumentWorkflowRequest request
    ) {
        LoanApplication application = get(id);
        Map<String, List<DocumentWorkflowItem>> documentsByType = new HashMap<>();
        for (DocumentWorkflowItem item : request.documents()) {
            if (!List.of("PAN", "IDENTITY_ADDRESS", "BANK_STATEMENTS", "SALARY_SLIPS", "EMPLOYMENT_PROOF",
                "INCOME_PROOF", "PROPERTY_DOCUMENTS", "PROPERTY_VALUATION", "BUSINESS_REGISTRATION",
                "GST_RETURNS", "FINANCIAL_STATEMENTS").contains(item.documentType())) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported document type: " + item.documentType());
            }
            if (!List.of("RECEIVED", "APPROVED", "NEEDS_REUPLOAD", "REJECTED").contains(item.status())) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported document status: " + item.status());
            }
            documentsByType.computeIfAbsent(item.documentType(), ignored -> new ArrayList<>()).add(item);
        }

        List<String> required = requiredDocuments(application);
        String documentState = required.stream()
            .map(type -> {
                List<DocumentWorkflowItem> items = documentsByType.get(type);
                if (items == null || items.isEmpty()) return type + "=MISSING";
                return type + "=" + items.stream()
                    .sorted(java.util.Comparator.comparing(item -> item.documentId().toString()))
                    .map(item -> item.status() + ":" + item.documentId())
                    .collect(java.util.stream.Collectors.joining(","));
            })
            .collect(java.util.stream.Collectors.joining(";"));
        String previousDocumentState = application.getWorkflowDocumentState();
        if (previousDocumentState == null) {
            previousDocumentState = required.stream()
                .map(type -> type + "=MISSING")
                .collect(java.util.stream.Collectors.joining(";"));
            application.setWorkflowDocumentState(previousDocumentState);
        }
        if (documentState.equals(previousDocumentState)) {
            return application;
        }
        application.setWorkflowDocumentState(documentState);

        if (application.getStatus() == ApplicationStatus.APPROVED || application.getStatus() == ApplicationStatus.REJECTED) {
            application.setUpdatedAt(Instant.now());
            return repository.save(application);
        }

        boolean allApproved = required.stream().allMatch(type -> {
            List<DocumentWorkflowItem> items = documentsByType.get(type);
            return items != null && !items.isEmpty()
                && items.stream().allMatch(item -> "APPROVED".equals(item.status()));
        });
        List<String> actionTypes = required.stream()
            .filter(type -> {
                List<DocumentWorkflowItem> items = documentsByType.get(type);
                return items != null && items.stream()
                    .anyMatch(item -> "NEEDS_REUPLOAD".equals(item.status()) || "REJECTED".equals(item.status()));
            })
            .toList();
        ApplicationStatus nextStatus = allApproved ? ApplicationStatus.UNDER_REVIEW : ApplicationStatus.DOCUMENTS_PENDING;
        boolean nextActionRequired = !actionTypes.isEmpty();
        String nextMessage;
        if (nextActionRequired) {
            String labels = actionTypes.stream().map(type -> type.replace('_', ' ').toLowerCase()).collect(java.util.stream.Collectors.joining(", "));
            nextMessage = "Action required: review or replace " + labels + ".";
        } else if (allApproved) {
            nextMessage = "All required documents are approved. The application is ready for loan review.";
        } else {
            nextMessage = "Waiting for all required documents to be uploaded and approved.";
        }
        boolean correctionReleased = application.isManualStatusOverride();
        application.setManualStatusOverride(false);
        application.setStatus(nextStatus);
        application.setStatusMessage(nextMessage);
        application.setActionRequired(nextActionRequired);
        application.setUpdatedAt(Instant.now());
        LoanApplication saved = repository.save(application);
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
        return saved;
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

    public record DocumentWorkflowItem(
        @NotNull UUID documentId,
        @NotBlank @Size(max = 40) String documentType,
        @NotBlank @Size(max = 30) String status
    ) {}

    public record DocumentWorkflowRequest(@NotNull @Size(max = 100) List<@Valid DocumentWorkflowItem> documents) {}
}
