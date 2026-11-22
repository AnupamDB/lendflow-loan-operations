package com.digitalloan.assessment;

import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.util.UUID;

@RestController
@RequestMapping("/api/assessments")
@CrossOrigin(origins = "*")
public class AssessmentController {
    @PostMapping
    public AssessmentResult assess(@Valid @RequestBody AssessmentRequest request) {
        BigDecimal monthlyIncome = request.monthlyIncome();
        BigDecimal monthlyEmi = request.requestedAmount()
            .divide(BigDecimal.valueOf(request.tenureMonths()), 2, java.math.RoundingMode.HALF_UP);
        double dti = monthlyIncome.signum() == 0 ? 1 : monthlyEmi.divide(monthlyIncome, 4, java.math.RoundingMode.HALF_UP).doubleValue();
        boolean eligible = dti <= 0.4 && request.creditScore() >= 650;
        String decision = eligible ? "APPROVE" : "MANUAL_REVIEW";
        return new AssessmentResult(request.applicationId(), decision, dti, "RULES_V1");
    }

    public record AssessmentRequest(
        @NotNull UUID applicationId,
        @NotNull @DecimalMin("1000") BigDecimal requestedAmount,
        @NotNull @Min(1) Integer tenureMonths,
        @NotNull @DecimalMin("0") BigDecimal monthlyIncome,
        @NotNull @Min(300) @Max(900) Integer creditScore
    ) {}

    public record AssessmentResult(UUID applicationId, String decision, double debtToIncomeRatio, String modelVersion) {}
}
