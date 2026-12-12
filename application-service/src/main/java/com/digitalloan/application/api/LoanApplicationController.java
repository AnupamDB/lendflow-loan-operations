package com.digitalloan.application.api;

import com.digitalloan.application.domain.ApplicationStatus;
import com.digitalloan.application.domain.ApplicationUpdate;
import com.digitalloan.application.domain.ApplicationUpdateRepository;
import com.digitalloan.application.domain.LoanApplication;
import com.digitalloan.application.domain.LoanApplicationRepository;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.UUID;
import java.time.Instant;

@RestController
@RequestMapping("/api/applications")
@CrossOrigin(origins = "*")
public class LoanApplicationController {
    private final LoanApplicationRepository repository;
    private final ApplicationUpdateRepository updateRepository;

    public LoanApplicationController(LoanApplicationRepository repository, ApplicationUpdateRepository updateRepository) {
        this.repository = repository;
        this.updateRepository = updateRepository;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    public LoanApplication create(@Valid @RequestBody CreateApplicationRequest request) {
        LoanApplication application = new LoanApplication();
        application.setLoanType(request.loanType());
        application.setApplicantName(request.applicantName());
        application.setRequestedAmount(request.requestedAmount());
        application.setTenureMonths(request.tenureMonths());
        application.setLoanPurpose(request.loanPurpose());
        application.setMonthlyIncome(request.monthlyIncome());
        application.setEmploymentType(request.employmentType());
        application.setPropertyAddress(request.propertyAddress());
        application.setPropertyValue(request.propertyValue());
        application.setBusinessName(request.businessName());
        application.setGstNumber(request.gstNumber());
        application.setStatus(ApplicationStatus.DOCUMENTS_PENDING);
        application.setStatusMessage("Upload the requested documents to continue.");
        LoanApplication saved = repository.save(application);
        updateRepository.save(new ApplicationUpdate(saved.getId(), saved.getStatus(), saved.getStatusMessage(), false, "SYSTEM"));
        return saved;
    }

    @GetMapping
    public List<LoanApplication> list() {
        return repository.findAll();
    }

    @GetMapping("/{id}")
    public LoanApplication get(@PathVariable UUID id) {
        return repository.findById(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Application not found"));
    }

    @GetMapping("/{id}/updates")
    public List<ApplicationUpdate> updates(@PathVariable UUID id) {
        get(id);
        return updateRepository.findByApplicationIdOrderByCreatedAtDesc(id);
    }

    @PutMapping("/{id}/status")
    @Transactional
    public LoanApplication updateStatus(
        @PathVariable UUID id,
        @RequestParam ApplicationStatus status,
        @RequestParam(required = false) @Size(max = 1000) String message,
        @RequestParam(defaultValue = "false") boolean actionRequired
    ) {
        LoanApplication application = get(id);
        application.setStatus(status);
        application.setStatusMessage(message);
        application.setActionRequired(actionRequired);
        application.setManualStatusOverride(true);
        application.setUpdatedAt(Instant.now());
        LoanApplication saved = repository.save(application);
        updateRepository.save(new ApplicationUpdate(saved.getId(), saved.getStatus(), saved.getStatusMessage(), saved.isActionRequired()));
        return saved;
    }

}
