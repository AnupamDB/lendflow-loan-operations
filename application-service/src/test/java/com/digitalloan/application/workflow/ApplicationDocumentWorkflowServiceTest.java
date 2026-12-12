package com.digitalloan.application.workflow;

import com.digitalloan.application.domain.ApplicationDocumentWorkflowState;
import com.digitalloan.application.domain.ApplicationDocumentWorkflowStateRepository;
import com.digitalloan.application.domain.ApplicationStatus;
import com.digitalloan.application.domain.ApplicationUpdateRepository;
import com.digitalloan.application.domain.LoanApplication;
import com.digitalloan.application.domain.LoanApplicationRepository;
import com.digitalloan.application.domain.LoanType;
import com.digitalloan.events.DocumentWorkflowChangedEvent;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class ApplicationDocumentWorkflowServiceTest {
    private static final UUID APPLICATION_ID = UUID.randomUUID();

    @Mock
    private LoanApplicationRepository applicationRepository;
    @Mock
    private ApplicationDocumentWorkflowStateRepository documentStateRepository;
    @Mock
    private ApplicationUpdateRepository updateRepository;

    private final Map<UUID, ApplicationDocumentWorkflowState> storedStates = new HashMap<>();
    private LoanApplication application;
    private ApplicationDocumentWorkflowService service;

    @BeforeEach
    void setUp() {
        application = new LoanApplication();
        application.setLoanType(LoanType.PERSONAL);
        application.setStatus(ApplicationStatus.DOCUMENTS_PENDING);
        service = new ApplicationDocumentWorkflowService(
            applicationRepository,
            documentStateRepository,
            updateRepository
        );

        when(applicationRepository.findByIdForUpdate(APPLICATION_ID)).thenReturn(Optional.of(application));
        when(applicationRepository.save(any(LoanApplication.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(documentStateRepository.findByApplicationIdAndDocumentId(any(), any()))
            .thenAnswer(invocation -> Optional.ofNullable(storedStates.get(invocation.getArgument(1))));
        when(documentStateRepository.saveAll(any())).thenAnswer(invocation -> {
            Iterable<ApplicationDocumentWorkflowState> states = invocation.getArgument(0);
            states.forEach(state -> storedStates.put(state.getDocumentId(), state));
            return states;
        });
        when(documentStateRepository.findByApplicationIdOrderByDocumentIdAsc(APPLICATION_ID))
            .thenAnswer(invocation -> new ArrayList<>(storedStates.values()));
        lenient().when(updateRepository.save(any())).thenAnswer(invocation -> invocation.getArgument(0));
    }

    @Test
    void ignoresDuplicateAndOutOfOrderDocumentVersions() {
        UUID documentId = UUID.randomUUID();
        service.apply(event(1, false, List.of(item(documentId, "BANK_STATEMENTS", "APPROVED", 2))));
        service.apply(event(2, false, List.of(item(documentId, "BANK_STATEMENTS", "RECEIVED", 1))));
        service.apply(event(1, false, List.of(item(documentId, "BANK_STATEMENTS", "APPROVED", 2))));

        ApplicationDocumentWorkflowState stored = storedStates.get(documentId);
        assertEquals(2, stored.getDocumentVersion());
        assertEquals("APPROVED", stored.getStatus());
        verify(updateRepository, times(1)).save(any());
    }

    @Test
    void marksApplicationActionRequiredWhenAnyRequiredCopyNeedsReplacement() {
        List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> initial = new ArrayList<>();
        initial.add(item(UUID.randomUUID(), "PAN", "APPROVED", 1));
        initial.add(item(UUID.randomUUID(), "IDENTITY_ADDRESS", "APPROVED", 1));
        initial.add(item(UUID.randomUUID(), "BANK_STATEMENTS", "APPROVED", 1));
        UUID secondBankStatement = UUID.randomUUID();
        initial.add(item(secondBankStatement, "BANK_STATEMENTS", "APPROVED", 1));
        initial.add(item(UUID.randomUUID(), "SALARY_SLIPS", "APPROVED", 1));
        initial.add(item(UUID.randomUUID(), "EMPLOYMENT_PROOF", "APPROVED", 1));
        service.apply(event(1, false, initial));
        assertEquals(ApplicationStatus.UNDER_REVIEW, application.getStatus());

        service.apply(event(2, false, List.of(item(secondBankStatement, "BANK_STATEMENTS", "NEEDS_REUPLOAD", 2))));

        assertEquals(ApplicationStatus.DOCUMENTS_PENDING, application.getStatus());
        assertTrue(application.isActionRequired());
    }

    @Test
    void bootstrapSnapshotDoesNotOverrideManualStatusCorrection() {
        application.setStatus(ApplicationStatus.UNDER_REVIEW);
        application.setManualStatusOverride(true);

        service.apply(event(1, true, List.of(item(UUID.randomUUID(), "PAN", "RECEIVED", 1))));

        assertEquals(ApplicationStatus.UNDER_REVIEW, application.getStatus());
        assertTrue(application.isManualStatusOverride());
        verify(updateRepository, never()).save(any());
    }

    private DocumentWorkflowChangedEvent event(
        long eventId,
        boolean bootstrap,
        List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> documents
    ) {
        return new DocumentWorkflowChangedEvent(
            1,
            eventId,
            APPLICATION_ID,
            Instant.now(),
            bootstrap,
            documents
        );
    }

    private DocumentWorkflowChangedEvent.DocumentWorkflowItem item(
        UUID documentId,
        String type,
        String status,
        long version
    ) {
        return new DocumentWorkflowChangedEvent.DocumentWorkflowItem(documentId, type, status, version);
    }
}
