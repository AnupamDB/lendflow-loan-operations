package com.digitalloan.application.workflow;

import com.digitalloan.events.DocumentWorkflowChangedEvent;
import com.digitalloan.events.WorkflowEventTopics;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;

@Component
public class DocumentWorkflowChangedListener {
    private static final Logger logger = LoggerFactory.getLogger(DocumentWorkflowChangedListener.class);

    private final ObjectMapper objectMapper;
    private final ApplicationDocumentWorkflowService workflowService;

    public DocumentWorkflowChangedListener(
        ObjectMapper objectMapper,
        ApplicationDocumentWorkflowService workflowService
    ) {
        this.objectMapper = objectMapper;
        this.workflowService = workflowService;
    }

    @KafkaListener(
        topics = WorkflowEventTopics.DOCUMENT_WORKFLOW_CHANGED,
        groupId = "${app.kafka.consumer.group-id:application-service}"
    )
    public void onDocumentWorkflowChanged(String payload) {
        DocumentWorkflowChangedEvent event;
        try {
            event = objectMapper.readValue(payload, DocumentWorkflowChangedEvent.class);
        } catch (JsonProcessingException error) {
            throw new IllegalArgumentException("Document workflow event JSON is invalid.", error);
        }
        workflowService.apply(event);
        logger.debug("Applied document workflow event {} for application {}.", event.eventId(), event.applicationId());
    }
}
