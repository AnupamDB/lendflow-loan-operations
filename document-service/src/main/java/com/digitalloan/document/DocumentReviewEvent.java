package com.digitalloan.document;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "document_review_events")
public class DocumentReviewEvent {
    @Id
    private UUID id;
    @Column(nullable = false)
    private UUID documentId;
    @Column(nullable = false)
    private String status;
    @Column(length = 1000)
    private String issue;
    @Column(nullable = false)
    private String reviewMode;
    @Column(nullable = false)
    private Instant createdAt;

    protected DocumentReviewEvent() {}

    public DocumentReviewEvent(UUID documentId, String status, String issue, String reviewMode) {
        this.documentId = documentId;
        this.status = status;
        this.issue = issue;
        this.reviewMode = reviewMode;
    }

    @PrePersist
    void initialize() {
        if (id == null) id = UUID.randomUUID();
        if (createdAt == null) createdAt = Instant.now();
    }

    public UUID getId() { return id; }
    public UUID getDocumentId() { return documentId; }
    public String getStatus() { return status; }
    public String getIssue() { return issue; }
    public String getReviewMode() { return reviewMode; }
    public Instant getCreatedAt() { return createdAt; }
}
