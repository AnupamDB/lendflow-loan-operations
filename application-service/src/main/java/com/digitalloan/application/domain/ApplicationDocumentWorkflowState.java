package com.digitalloan.application.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

import java.util.UUID;

@Entity
@Table(
    name = "application_document_workflow_state",
    uniqueConstraints = @UniqueConstraint(
        name = "uk_application_document_workflow_state",
        columnNames = {"application_id", "document_id"}
    )
)
public class ApplicationDocumentWorkflowState {
    @Id
    private UUID id;

    @Column(name = "application_id", nullable = false)
    private UUID applicationId;

    @Column(name = "document_id", nullable = false)
    private UUID documentId;

    @Column(nullable = false, length = 40)
    private String documentType;

    @Column(nullable = false, length = 30)
    private String status;

    @Column(nullable = false)
    private long documentVersion;

    protected ApplicationDocumentWorkflowState() {}

    public ApplicationDocumentWorkflowState(
        UUID applicationId,
        UUID documentId,
        String documentType,
        String status,
        long documentVersion
    ) {
        this.applicationId = applicationId;
        this.documentId = documentId;
        this.documentType = documentType;
        this.status = status;
        this.documentVersion = documentVersion;
    }

    @PrePersist
    void initialize() {
        if (id == null) id = UUID.randomUUID();
    }

    public UUID getId() { return id; }
    public UUID getApplicationId() { return applicationId; }
    public UUID getDocumentId() { return documentId; }
    public String getDocumentType() { return documentType; }
    public String getStatus() { return status; }
    public long getDocumentVersion() { return documentVersion; }

    public void apply(String documentType, String status, long documentVersion) {
        this.documentType = documentType;
        this.status = status;
        this.documentVersion = documentVersion;
    }
}
