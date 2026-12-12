package com.digitalloan.document;

import com.digitalloan.events.DocumentWorkflowChangedEvent;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Service
public class DocumentWorkflowOutboxService {
    private static final int DISPATCH_BATCH_SIZE = 5;
    private static final long CLAIM_LEASE_SECONDS = 180;

    private final DocumentWorkflowOutboxRepository outboxRepository;
    private final ObjectMapper objectMapper;

    public DocumentWorkflowOutboxService(
        DocumentWorkflowOutboxRepository outboxRepository,
        ObjectMapper objectMapper
    ) {
        this.outboxRepository = outboxRepository;
        this.objectMapper = objectMapper;
    }

    @Transactional
    public void enqueueSnapshot(UUID applicationId, List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> documents, boolean bootstrap) {
        try {
            String documentsJson = objectMapper.writeValueAsString(documents);
            outboxRepository.save(new DocumentWorkflowOutbox(applicationId, documentsJson, bootstrap));
        } catch (JsonProcessingException error) {
            throw new IllegalStateException("Unable to serialize document workflow event.", error);
        }
    }

    @Transactional
    public List<Long> claimDispatchable() {
        Instant now = Instant.now();
        List<DocumentWorkflowOutbox> events = outboxRepository.findDispatchable(now, PageRequest.of(0, DISPATCH_BATCH_SIZE));
        events.forEach(event -> event.claimUntil(now.plusSeconds(CLAIM_LEASE_SECONDS)));
        return events.stream().map(DocumentWorkflowOutbox::getId).toList();
    }

    @Transactional(readOnly = true)
    public Optional<DocumentWorkflowChangedEvent> getEvent(Long id) {
        return outboxRepository.findById(id).map(event -> {
            try {
                List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> documents =
                    objectMapper.readValue(event.getDocumentsJson(), new TypeReference<>() {});
                return new DocumentWorkflowChangedEvent(
                    com.digitalloan.events.WorkflowEventTopics.SCHEMA_VERSION,
                    event.getId(),
                    event.getApplicationId(),
                    event.getCreatedAt(),
                    event.isBootstrapSnapshot(),
                    documents
                );
            } catch (JsonProcessingException error) {
                throw new IllegalStateException("Stored document workflow event is invalid.", error);
            }
        });
    }

    @Transactional
    public void markPublished(Long id) {
        outboxRepository.findById(id).ifPresent(event -> event.markPublished(Instant.now()));
    }

    @Transactional
    public int markFailed(Long id, String errorCode) {
        return outboxRepository.findById(id)
            .map(event -> {
                event.markFailed(Instant.now(), errorCode);
                return event.getAttempts();
            })
            .orElseThrow(() -> new IllegalStateException("Document workflow outbox event was not found."));
    }

    @Transactional
    public boolean enqueueBootstrapIfMissing(UUID applicationId, List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> documents) {
        if (outboxRepository.existsByApplicationIdAndBootstrapSnapshotTrue(applicationId)) return false;
        try {
            String documentsJson = objectMapper.writeValueAsString(documents);
            outboxRepository.save(new DocumentWorkflowOutbox(applicationId, documentsJson, true));
        } catch (JsonProcessingException error) {
            throw new IllegalStateException("Unable to serialize document workflow bootstrap event.", error);
        }
        return true;
    }
}
