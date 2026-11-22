package com.digitalloan.application.api;

import com.digitalloan.application.domain.LoanType;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

import java.math.BigDecimal;

public record CreateApplicationRequest(
    @NotNull LoanType loanType,
    @NotBlank String applicantName,
    @NotNull @DecimalMin("1000") BigDecimal requestedAmount,
    @NotNull @Min(1) Integer tenureMonths,
    String loanPurpose,
    @DecimalMin("0") BigDecimal monthlyIncome,
    String employmentType,
    String propertyAddress,
    @DecimalMin("0") BigDecimal propertyValue,
    String businessName,
    String gstNumber
) {}
