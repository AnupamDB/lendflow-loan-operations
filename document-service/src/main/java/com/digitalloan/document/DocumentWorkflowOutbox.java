package com.digitalloan.document;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "document_workflow_outbox")
public class DocumentWorkflowOutbox {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private UUID applicationId;

    @Column(nullable = false, columnDefinition = "text")
    private String documentsJson;

    @Column(nullable = false)
    private boolean bootstrapSnapshot;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(nullable = false)
    private Instant nextAttemptAt;

    private Instant lockedUntil;
    private Instant publishedAt;

    @Column(nullable = false)
    private int attempts;

    @Column(length = 200)
    private String lastError;

    protected DocumentWorkflowOutbox() {}

    public DocumentWorkflowOutbox(UUID applicationId, String documentsJson, boolean bootstrapSnapshot) {
        this.applicationId = applicationId;
        this.documentsJson = documentsJson;
        this.bootstrapSnapshot = bootstrapSnapshot;
    }

    @PrePersist
    void initialize() {
        if (createdAt == null) createdAt = Instant.now();
        if (nextAttemptAt == null) nextAttemptAt = createdAt;
    }

    public Long getId() { return id; }
    public UUID getApplicationId() { return applicationId; }
    public String getDocumentsJson() { return documentsJson; }
    public boolean isBootstrapSnapshot() { return bootstrapSnapshot; }
    public Instant getCreatedAt() { return createdAt; }
    public int getAttempts() { return attempts; }

    public void claimUntil(Instant time) {
        lockedUntil = time;
    }

    public boolean isDispatchableAt(Instant time) {
        return publishedAt == null
            && !nextAttemptAt.isAfter(time)
            && (lockedUntil == null || !lockedUntil.isAfter(time));
    }

    public void markPublished(Instant time) {
        publishedAt = time;
        lockedUntil = null;
        lastError = null;
    }

    public void markFailed(Instant time, String errorCode) {
        attempts++;
        long delaySeconds = Math.min(300, 1L << Math.min(attempts - 1, 8));
        nextAttemptAt = time.plusSeconds(delaySeconds);
        lockedUntil = null;
        lastError = errorCode.length() <= 200 ? errorCode : errorCode.substring(0, 200);
    }
}
