package com.digitalloan.document;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;

@Entity
@Table(name = "document_screening_events")
public class DocumentScreeningEvent {
    public static final String MODE_HOSTED_REDACTED = "HOSTED_REDACTED";
    public static final String MODE_LOCAL_RULES = "LOCAL_RULES";
    private static final ObjectMapper JSON = new ObjectMapper();

    /** A single flag with the rows or values that triggered it. Produced locally; never by a hosted model. */
    public record EvidenceDetail(String code, String severity, List<Integer> pages, String message) {}

    @Id
    private UUID id;
    @Column(nullable = false)
    private UUID documentId;
    @Column(nullable = false, length = 100)
    private String provider;
    @Column(nullable = false, length = 200)
    private String modelId;
    @Column(nullable = false)
    private boolean nonPiiConfirmed;
    @Column
    private Boolean redactionApplied;
    @Column
    private Boolean suspicious;
    @Column(length = 10)
    private String severity;
    @Column(length = 500)
    private String findingCodes;
    @Column(length = 100)
    private String evidencePages;
    @Column(length = 30)
    private String employeeReviewStatus;
    @Column(length = 1000)
    private String employeeReviewNote;
    @Column
    private Instant employeeReviewedAt;
    @Column(nullable = false, length = 30)
    private String documentTypeMatch;
    @Column(nullable = false, length = 30)
    private String legibility;
    @Column(nullable = false, length = 40)
    private String recommendation;
    @Column(length = 200)
    private String issueCodes;
    @Column(nullable = false)
    private int pagesAnalyzed;
    @Column(nullable = false)
    private int totalPages;
    @Column(nullable = false)
    private Instant createdAt;
    @Column(length = 30)
    private String analysisMode;
    @Column(length = 16000)
    private String evidenceDetails;

    protected DocumentScreeningEvent() {}

    public DocumentScreeningEvent(
        UUID documentId,
        String provider,
        String modelId,
        String documentTypeMatch,
        String legibility,
        String recommendation,
        List<String> issueCodes,
        int pagesAnalyzed,
        int totalPages,
        boolean redactionApplied,
        boolean suspicious,
        String severity,
        List<String> findingCodes,
        List<Integer> evidencePages,
        String analysisMode,
        List<EvidenceDetail> evidenceDetails
    ) {
        this.analysisMode = analysisMode;
        try {
            this.evidenceDetails = evidenceDetails == null || evidenceDetails.isEmpty()
                ? null
                : JSON.writeValueAsString(evidenceDetails);
        } catch (JsonProcessingException exception) {
            throw new IllegalArgumentException("Evidence details could not be stored", exception);
        }
        this.documentId = documentId;
        this.provider = provider;
        this.modelId = modelId;
        this.nonPiiConfirmed = false;
        this.redactionApplied = redactionApplied;
        this.suspicious = suspicious;
        this.severity = severity;
        this.findingCodes = String.join(",", findingCodes);
        this.evidencePages = evidencePages.stream().map(String::valueOf).collect(java.util.stream.Collectors.joining(","));
        this.employeeReviewStatus = "PENDING";
        this.documentTypeMatch = documentTypeMatch;
        this.legibility = legibility;
        this.recommendation = recommendation;
        this.issueCodes = String.join(",", issueCodes);
        this.pagesAnalyzed = pagesAnalyzed;
        this.totalPages = totalPages;
    }

    @PrePersist
    void initialize() {
        if (id == null) id = UUID.randomUUID();
        if (createdAt == null) createdAt = Instant.now();
    }

    public UUID getId() { return id; }
    public UUID getDocumentId() { return documentId; }
    public String getProvider() { return provider; }
    public String getModelId() { return modelId; }
    public Boolean getRedactionApplied() { return redactionApplied; }
    public boolean isSuspicious() { return Boolean.TRUE.equals(suspicious); }
    public String getSeverity() { return severity; }
    public List<String> getFindingCodes() {
        return findingCodes == null || findingCodes.isBlank() ? List.of() : Arrays.asList(findingCodes.split(","));
    }
    public List<Integer> getEvidencePages() {
        return evidencePages == null || evidencePages.isBlank()
            ? List.of()
            : Arrays.stream(evidencePages.split(",")).map(Integer::parseInt).toList();
    }
    public String getAnalysisMode() { return analysisMode == null ? MODE_HOSTED_REDACTED : analysisMode; }
    @JsonIgnore
    public boolean isLocalRules() { return MODE_LOCAL_RULES.equals(analysisMode); }
    public List<EvidenceDetail> getEvidenceDetails() {
        if (evidenceDetails == null || evidenceDetails.isBlank()) return List.of();
        try {
            return JSON.readValue(evidenceDetails, new TypeReference<List<EvidenceDetail>>() {});
        } catch (JsonProcessingException exception) {
            return List.of();
        }
    }
    /** A newer run of the same checks replaces a result nobody has reviewed yet. */
    public void supersede() {
        if ("PENDING".equals(getEmployeeReviewStatus())) {
            this.employeeReviewStatus = "SUPERSEDED";
            this.employeeReviewedAt = Instant.now();
        }
    }
    public String getEmployeeReviewStatus() { return employeeReviewStatus == null ? "PENDING" : employeeReviewStatus; }
    public String getEmployeeReviewNote() { return employeeReviewNote; }
    public Instant getEmployeeReviewedAt() { return employeeReviewedAt; }
    public void review(String status, String note) {
        this.employeeReviewStatus = status;
        this.employeeReviewNote = note;
        this.employeeReviewedAt = Instant.now();
    }
    public String getDocumentTypeMatch() { return documentTypeMatch; }
    public String getLegibility() { return legibility; }
    public String getRecommendation() { return recommendation; }
    public List<String> getIssueCodes() {
        return issueCodes == null || issueCodes.isBlank() ? List.of() : Arrays.asList(issueCodes.split(","));
    }
    public int getPagesAnalyzed() { return pagesAnalyzed; }
    public int getTotalPages() { return totalPages; }
    public Instant getCreatedAt() { return createdAt; }
}
