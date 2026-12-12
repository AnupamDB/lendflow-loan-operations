package com.digitalloan.events;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public record DocumentWorkflowChangedEvent(
    int schemaVersion,
    long eventId,
    UUID applicationId,
    Instant occurredAt,
    boolean bootstrapSnapshot,
    List<DocumentWorkflowItem> documents
) {
    public record DocumentWorkflowItem(
        UUID documentId,
        String documentType,
        String status,
        long version
    ) {}
}
