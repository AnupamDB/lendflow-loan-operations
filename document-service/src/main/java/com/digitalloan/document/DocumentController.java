package com.digitalloan.document;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.core.io.Resource;
import org.springframework.core.io.UrlResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ContentDisposition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.time.Instant;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/documents")
@CrossOrigin(origins = "*")
public class DocumentController {
    private final DocumentRepository repository;
    private final DocumentReviewEventRepository reviewEventRepository;
    private final DocumentScreeningEventRepository screeningEventRepository;
    private final Path uploadRoot;
    private final RestClient applicationServiceClient;

    public DocumentController(
        DocumentRepository repository,
        DocumentReviewEventRepository reviewEventRepository,
        DocumentScreeningEventRepository screeningEventRepository,
        @Value("${documents.storage-path:uploads}") String storagePath,
        @Value("${application-service.url:http://localhost:8081}") String applicationServiceUrl
    ) {
        this.repository = repository;
        this.reviewEventRepository = reviewEventRepository;
        this.screeningEventRepository = screeningEventRepository;
        this.uploadRoot = Paths.get(storagePath).toAbsolutePath().normalize();
        this.applicationServiceClient = RestClient.builder().baseUrl(applicationServiceUrl).build();
    }

    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    public DocumentRecord upload(
        @RequestParam UUID applicationId,
        @RequestParam @NotBlank String documentType,
        @RequestParam MultipartFile file
    ) throws IOException {
        if (file.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File is empty");
        }
        if (file.getSize() > 10 * 1024 * 1024) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "File exceeds the 10 MB limit");
        }

        Files.createDirectories(uploadRoot);
        String fileName = StringUtils.getFilename(StringUtils.cleanPath(file.getOriginalFilename()));
        if (!StringUtils.hasText(fileName)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File name is invalid");
        }
        String objectName = UUID.randomUUID().toString();
        Path target = uploadRoot.resolve(objectName).normalize();
        if (!target.startsWith(uploadRoot)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "File name is invalid");
        }
        String lowerName = fileName.toLowerCase(java.util.Locale.ROOT);
        String contentType = file.getContentType();
        boolean supportedType = lowerName.endsWith(".pdf") || lowerName.endsWith(".png")
            || lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg");
        boolean supportedContent = MediaType.APPLICATION_PDF_VALUE.equals(contentType)
            || MediaType.IMAGE_PNG_VALUE.equals(contentType) || MediaType.IMAGE_JPEG_VALUE.equals(contentType);
        if (!supportedType || !supportedContent) {
            throw new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Upload a PDF, PNG, or JPEG document");
        }
        try (var input = file.getInputStream()) {
            Files.copy(input, target);
        }

        DocumentRecord saved;
        try {
            saved = repository.save(new DocumentRecord(applicationId, documentType, fileName, objectName, file.getSize()));
        } catch (RuntimeException exception) {
            Files.deleteIfExists(target);
            throw exception;
        }
        synchronizeApplicationWorkflow(applicationId);
        return saved;
    }

    @GetMapping
    public List<DocumentRecord> list(@RequestParam UUID applicationId) {
        return repository.findByApplicationIdOrderByUploadedAtAsc(applicationId);
    }

    @GetMapping("/{id}")
    public DocumentRecord get(@PathVariable UUID id) {
        return repository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Document not found"));
    }

    @GetMapping("/{id}/content")
    public org.springframework.http.ResponseEntity<Resource> download(
        @PathVariable UUID id,
        @RequestParam(defaultValue = "false") boolean inline
    ) throws IOException {
        DocumentRecord document = repository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Document not found"));
        Path file = uploadRoot.resolve(document.getObjectName()).normalize();
        if (!file.startsWith(uploadRoot) || !Files.isRegularFile(file)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Document file not found");
        }
        Resource resource = new UrlResource(file.toUri());
        // Inline previews are served only as the three accepted upload types; nosniff stops the
        // browser from reinterpreting a mislabeled file as something executable such as HTML.
        MediaType previewType = previewMediaType(document.getFileName());
        boolean servePreview = inline && previewType != null;
        ContentDisposition disposition = (servePreview ? ContentDisposition.inline() : ContentDisposition.attachment())
            .filename(document.getFileName(), StandardCharsets.UTF_8)
            .build();
        return org.springframework.http.ResponseEntity.ok()
            .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
            .header("X-Content-Type-Options", "nosniff")
            .contentType(servePreview ? previewType : MediaType.APPLICATION_OCTET_STREAM)
            .body(resource);
    }

    private static MediaType previewMediaType(String fileName) {
        String lower = fileName.toLowerCase(java.util.Locale.ROOT);
        if (lower.endsWith(".pdf")) return MediaType.APPLICATION_PDF;
        if (lower.endsWith(".png")) return MediaType.IMAGE_PNG;
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return MediaType.IMAGE_JPEG;
        return null;
    }

    @PatchMapping("/{id}/review")
    @Transactional
    public DocumentRecord review(@PathVariable UUID id, @Valid @RequestBody DocumentReviewRequest request) {
        DocumentRecord document = repository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Document not found"));
        if (!List.of("APPROVED", "NEEDS_REUPLOAD", "REJECTED").contains(request.status())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Review status must be APPROVED, NEEDS_REUPLOAD, or REJECTED");
        }
        if ("NEEDS_REUPLOAD".equals(request.status()) && !StringUtils.hasText(request.issue())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "An issue description is required when requesting a replacement");
        }
        if (!"MANUAL_PRIVATE".equals(request.reviewMode())) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "AI document screening is not configured; use manual private review");
        }
        document.setStatus(request.status());
        document.setIssue(request.issue());
        document.setReviewMode(request.reviewMode());
        DocumentRecord saved = repository.save(document);
        reviewEventRepository.save(new DocumentReviewEvent(saved.getId(), saved.getStatus(), saved.getIssue(), saved.getReviewMode()));
        synchronizeApplicationWorkflow(saved.getApplicationId());
        return saved;
    }

    private void synchronizeApplicationWorkflow(UUID applicationId) {
        List<DocumentWorkflowItem> workflow = repository.findByApplicationIdOrderByUploadedAtAsc(applicationId).stream()
            .map(document -> new DocumentWorkflowItem(document.getId(), document.getDocumentType(), document.getStatus()))
            .toList();
        try {
            applicationServiceClient.post()
                .uri("/api/applications/{id}/document-workflow", applicationId)
                .body(new DocumentWorkflowRequest(workflow))
                .retrieve()
                .toBodilessEntity();
        } catch (RestClientException exception) {
            throw new ResponseStatusException(
                HttpStatus.BAD_GATEWAY,
                "The document was saved, but automatic application tracking could not be updated. Retry after the application service is available.",
                exception
            );
        }
    }

    private record DocumentWorkflowItem(UUID documentId, String documentType, String status) {}
    private record DocumentWorkflowRequest(List<DocumentWorkflowItem> documents) {}

    @GetMapping("/{id}/reviews")
    public List<DocumentReviewEvent> reviews(@PathVariable UUID id) {
        if (!repository.existsById(id)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Document not found");
        }
        return reviewEventRepository.findByDocumentIdOrderByCreatedAtDesc(id);
    }

    @PostMapping("/{id}/screenings")
    @ResponseStatus(HttpStatus.CREATED)
    public DocumentScreeningEvent recordScreening(
        @PathVariable UUID id,
        @Valid @RequestBody DocumentScreeningRequest request
    ) {
        DocumentRecord document = get(id);
        if (!List.of("BANK_STATEMENTS", "SALARY_SLIPS").contains(document.getDocumentType())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Only bank statements and salary slips can have screening results");
        }
        String mode = request.analysisMode();
        if (!List.of(DocumentScreeningEvent.MODE_HOSTED_REDACTED, DocumentScreeningEvent.MODE_LOCAL_RULES).contains(mode)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Unsupported analysis mode");
        }
        boolean localRules = DocumentScreeningEvent.MODE_LOCAL_RULES.equals(mode);
        // Hosted screening sends derived content to a third party, so it must be redacted.
        // Local rules never leave the platform and therefore need no redaction.
        if (!localRules && !request.redactionApplied()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Screening results require local redaction");
        }
        if (!localRules && !request.evidenceDetails().isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Hosted screening results cannot include evidence values");
        }
        boolean pagesValid = localRules
            ? request.totalPages() >= 0 && request.totalPages() <= 40 && request.pagesAnalyzed() == request.totalPages()
            : request.totalPages() >= 1 && request.totalPages() <= 5 && request.pagesAnalyzed() == request.totalPages();
        if (!List.of("MATCH", "MISMATCH", "UNCERTAIN").contains(request.documentTypeMatch())
            || !List.of("CLEAR", "PARTIAL", "UNREADABLE").contains(request.legibility())
            || !List.of("READY_FOR_HUMAN_REVIEW", "REQUEST_BETTER_COPY", "MANUAL_REVIEW").contains(request.recommendation())
            || !pagesValid
            || (!localRules && request.evidencePages().size() > 5)
            || (!localRules && request.findingCodes().size() > 6)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Screening result is invalid or incomplete");
        }
        List<String> allowedFindings = localRules ? LOCAL_FINDING_CODES : HOSTED_FINDING_CODES;
        if (request.issueCodes().stream().anyMatch(code -> !List.of(
            "BLUR", "LOW_RESOLUTION", "CUT_OFF_CONTENT", "MISSING_PAGES", "WRONG_DOCUMENT_TYPE", "UNKNOWN", "NO_ISSUES"
        ).contains(code))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Screening contains an unsupported issue code");
        }
        if (!List.of("NONE", "LOW", "MEDIUM", "HIGH").contains(request.severity())
            || request.suspicious() == "NONE".equals(request.severity())
            || request.suspicious() == request.findingCodes().contains("NO_SUSPICIOUS_INDICATORS")
            || request.findingCodes().stream().anyMatch(code -> !allowedFindings.contains(code))
            || request.findingCodes().isEmpty()
            || request.evidencePages().stream().anyMatch(page -> page < 1 || page > request.totalPages())
            || request.evidenceDetails().stream().anyMatch(detail -> !request.findingCodes().contains(detail.code())
                || !List.of("LOW", "MEDIUM", "HIGH").contains(detail.severity())
                || detail.pages().stream().anyMatch(page -> page < 1 || page > request.totalPages()))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Financial screening findings are invalid");
        }
        if (localRules) {
            screeningEventRepository.findByDocumentIdOrderByCreatedAtDesc(id).stream()
                .filter(DocumentScreeningEvent::isLocalRules)
                .forEach(previous -> {
                    previous.supersede();
                    screeningEventRepository.save(previous);
                });
        }
        return screeningEventRepository.save(new DocumentScreeningEvent(
            id,
            request.provider(),
            request.modelId(),
            request.documentTypeMatch(),
            request.legibility(),
            request.recommendation(),
            request.issueCodes(),
            request.pagesAnalyzed(),
            request.totalPages(),
            request.redactionApplied(),
            request.suspicious(),
            request.severity(),
            request.findingCodes(),
            request.evidencePages(),
            mode,
            request.evidenceDetails().stream()
                .map(detail -> new DocumentScreeningEvent.EvidenceDetail(detail.code(), detail.severity(), detail.pages(), detail.message()))
                .toList()
        ));
    }

    private static final List<String> HOSTED_FINDING_CODES = List.of(
        "POSSIBLE_DUPLICATE_TRANSACTION", "IRREGULAR_INCOME_PATTERN", "UNEXPLAINED_LARGE_TRANSACTION",
        "STATEMENT_PERIOD_GAP", "SALARY_AMOUNT_VARIATION", "PAYSLIP_ARITHMETIC_MISMATCH",
        "INCONSISTENT_DOCUMENT_PERIOD", "UNCLEAR_OR_UNVERIFIABLE", "NO_SUSPICIOUS_INDICATORS"
    );
    private static final List<String> LOCAL_FINDING_CODES = java.util.stream.Stream.concat(
        HOSTED_FINDING_CODES.stream(),
        java.util.stream.Stream.of("BALANCE_MISMATCH", "SALARY_CREDIT_NOT_FOUND")
    ).toList();

    @GetMapping("/{id}/screenings")
    public List<DocumentScreeningEvent> screenings(@PathVariable UUID id) {
        if (!repository.existsById(id)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Document not found");
        }
        return screeningEventRepository.findByDocumentIdOrderByCreatedAtDesc(id);
    }

    @GetMapping("/screening-findings")
    public List<ScreeningFinding> screeningFindings() {
        return screeningEventRepository.findAllByOrderByCreatedAtDesc().stream()
            .filter(event -> Boolean.TRUE.equals(event.getRedactionApplied()) || event.isLocalRules())
            .filter(event -> !"SUPERSEDED".equals(event.getEmployeeReviewStatus()))
            .map(event -> repository.findById(event.getDocumentId())
                .filter(document -> List.of("BANK_STATEMENTS", "SALARY_SLIPS").contains(document.getDocumentType()))
                .map(document -> new ScreeningFinding(document, event))
                .orElse(null))
            .filter(java.util.Objects::nonNull)
            .toList();
    }

    @PatchMapping("/{id}/screenings/{eventId}/review")
    public DocumentScreeningEvent reviewScreeningFinding(
        @PathVariable UUID id,
        @PathVariable UUID eventId,
        @Valid @RequestBody ScreeningFindingReviewRequest request
    ) {
        DocumentScreeningEvent event = screeningEventRepository.findById(eventId)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Screening result not found"));
        if (!event.getDocumentId().equals(id)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Screening result not found");
        }
        if (!List.of("CONFIRMED", "NOT_SUSPICIOUS").contains(request.status())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose confirmed or not suspicious");
        }
        event.review(request.status(), request.note());
        return screeningEventRepository.save(event);
    }

    public record ScreeningFinding(DocumentRecord document, DocumentScreeningEvent screening) {}

    public record DocumentScreeningRequest(
        @NotBlank @Size(max = 100) String provider,
        @NotBlank @Size(max = 200) String modelId,
        boolean redactionApplied,
        boolean suspicious,
        @NotBlank String severity,
        @NotNull @Size(max = 12) List<@NotBlank String> findingCodes,
        @NotNull @Size(max = 20) List<Integer> evidencePages,
        @NotBlank String documentTypeMatch,
        @NotBlank String legibility,
        @NotBlank String recommendation,
        @NotNull @Size(max = 7) List<@NotBlank String> issueCodes,
        int pagesAnalyzed,
        int totalPages,
        String analysisMode,
        @Size(max = 25) List<@Valid EvidenceDetailRequest> evidenceDetails
    ) {
        public DocumentScreeningRequest {
            if (analysisMode == null || analysisMode.isBlank()) analysisMode = DocumentScreeningEvent.MODE_HOSTED_REDACTED;
            if (evidenceDetails == null) evidenceDetails = List.of();
        }
    }

    public record EvidenceDetailRequest(
        @NotBlank String code,
        @NotBlank String severity,
        @NotNull @Size(max = 20) List<Integer> pages,
        @NotBlank @Size(max = 300) String message
    ) {}

    public record ScreeningFindingReviewRequest(
        @NotBlank String status,
        @Size(max = 1000) String note
    ) {}

    public record DocumentReviewRequest(
        @NotBlank String status,
        @Size(max = 1000) String issue,
        String reviewMode
    ) {
        public DocumentReviewRequest {
            if (reviewMode == null || reviewMode.isBlank()) reviewMode = "MANUAL_PRIVATE";
        }
    }
}
