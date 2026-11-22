package com.digitalloan.application.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "application_updates")
public class ApplicationUpdate {
    @Id
    private UUID id;
    @Column(nullable = false)
    private UUID applicationId;
    @Column(nullable = false)
    private String status;
    @Column(length = 1000)
    private String message;
    private Boolean actionRequired;
    @Column(length = 20)
    private String source;
    @Column(nullable = false)
    private Instant createdAt;

    protected ApplicationUpdate() {}

    public ApplicationUpdate(UUID applicationId, ApplicationStatus status, String message, boolean actionRequired) {
        this(applicationId, status, message, actionRequired, "MANUAL");
    }

    public ApplicationUpdate(UUID applicationId, ApplicationStatus status, String message, boolean actionRequired, String source) {
        this.applicationId = applicationId;
        this.status = status.name();
        this.message = message;
        this.actionRequired = actionRequired;
        this.source = source;
    }

    @PrePersist
    void initialize() {
        if (id == null) id = UUID.randomUUID();
        if (createdAt == null) createdAt = Instant.now();
    }

    public UUID getId() { return id; }
    public UUID getApplicationId() { return applicationId; }
    public String getStatus() { return status; }
    public String getMessage() { return message; }
    public boolean isActionRequired() { return Boolean.TRUE.equals(actionRequired); }
    public String getSource() { return source == null ? "LEGACY" : source; }
    public Instant getCreatedAt() { return createdAt; }
}
