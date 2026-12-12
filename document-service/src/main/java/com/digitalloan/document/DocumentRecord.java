package com.digitalloan.document;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import com.fasterxml.jackson.annotation.JsonIgnore;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "loan_documents")
public class DocumentRecord {
    @Id
    private UUID id;
    @Column(nullable = false)
    private UUID applicationId;
    @Column(nullable = false)
    private String documentType;
    @Column(nullable = false)
    private String fileName;
    @Column(nullable = false)
    private String objectName;
    @Column(nullable = false)
    private long size;
    @Column(nullable = false)
    private String status;
    @Column(nullable = true)
    private String reviewMode;
    @Column(length = 1000)
    private String issue;
    @Column(nullable = false)
    private Instant uploadedAt;
    @Column
    private Long workflowVersion;

    protected DocumentRecord() {}

    public DocumentRecord(UUID applicationId, String documentType, String fileName, String objectName, long size) {
        this.applicationId = applicationId;
        this.documentType = documentType;
        this.fileName = fileName;
        this.objectName = objectName;
        this.size = size;
        this.status = "RECEIVED";
        this.reviewMode = "MANUAL_PRIVATE";
    }

    @PrePersist
    void initialize() {
        if (id == null) id = UUID.randomUUID();
        if (uploadedAt == null) uploadedAt = Instant.now();
        if (workflowVersion == null) workflowVersion = 1L;
    }

    public UUID getId() { return id; }
    public UUID getApplicationId() { return applicationId; }
    public String getDocumentType() { return documentType; }
    public String getFileName() { return fileName; }
    public long getSize() { return size; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public String getReviewMode() { return reviewMode == null ? "MANUAL_PRIVATE" : reviewMode; }
    public void setReviewMode(String reviewMode) { this.reviewMode = reviewMode; }
    public String getIssue() { return issue; }
    public void setIssue(String issue) { this.issue = issue; }
    public Instant getUploadedAt() { return uploadedAt; }
    public long getWorkflowVersion() { return workflowVersion == null ? 1L : workflowVersion; }
    public void advanceWorkflowVersion() { workflowVersion = getWorkflowVersion() + 1; }
    @JsonIgnore
    public String getObjectName() { return objectName; }
}
