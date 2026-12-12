package com.digitalloan.document;

import com.digitalloan.events.DocumentWorkflowChangedEvent;
import com.digitalloan.events.WorkflowEventTopics;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.KafkaException;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

@Component
public class DocumentWorkflowOutboxPublisher {
    private static final Logger logger = LoggerFactory.getLogger(DocumentWorkflowOutboxPublisher.class);
    private static final long PUBLISH_TIMEOUT_SECONDS = 35;

    private final DocumentWorkflowOutboxService outboxService;
    private final KafkaTemplate<String, String> kafkaTemplate;
    private final ObjectMapper objectMapper;

    public DocumentWorkflowOutboxPublisher(
        DocumentWorkflowOutboxService outboxService,
        KafkaTemplate<String, String> kafkaTemplate,
        ObjectMapper objectMapper
    ) {
        this.outboxService = outboxService;
        this.kafkaTemplate = kafkaTemplate;
        this.objectMapper = objectMapper;
    }

    @Scheduled(fixedDelayString = "${app.kafka.outbox.poll-interval-ms:1000}")
    public void publishPendingEvents() {
        for (Long eventId : outboxService.claimDispatchable()) {
            publish(eventId);
        }
    }

    private void publish(Long eventId) {
        DocumentWorkflowChangedEvent event;
        try {
            event = outboxService.getEvent(eventId)
                .orElseThrow(() -> new IllegalStateException("Claimed document workflow event was not found."));
        } catch (IllegalStateException error) {
            int attempts = outboxService.markFailed(eventId, "INVALID_OUTBOX_EVENT");
            logger.error("Unable to read document workflow outbox event {} (attempt {}).", eventId, attempts);
            return;
        }

        String payload;
        try {
            payload = objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException error) {
            int attempts = outboxService.markFailed(eventId, "EVENT_SERIALIZATION_FAILED");
            logger.error("Unable to serialize document workflow outbox event {} (attempt {}).", eventId, attempts);
            return;
        }

        try {
            kafkaTemplate.send(
                WorkflowEventTopics.DOCUMENT_WORKFLOW_CHANGED,
                event.applicationId().toString(),
                payload
            ).get(PUBLISH_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            outboxService.markPublished(eventId);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            int attempts = outboxService.markFailed(eventId, "PUBLISH_INTERRUPTED");
            logger.warn("Publishing document workflow event {} was interrupted (attempt {}).", eventId, attempts);
        } catch (ExecutionException | TimeoutException | KafkaException error) {
            String errorCode = error.getClass().getSimpleName().toUpperCase();
            int attempts = outboxService.markFailed(eventId, errorCode);
            logger.warn("Unable to publish document workflow event {} (attempt {}, {}).", eventId, attempts, errorCode);
        }
    }
}
