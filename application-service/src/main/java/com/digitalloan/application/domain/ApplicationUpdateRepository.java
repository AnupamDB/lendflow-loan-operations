package com.digitalloan.application.domain;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface ApplicationUpdateRepository extends JpaRepository<ApplicationUpdate, UUID> {
    List<ApplicationUpdate> findByApplicationIdOrderByCreatedAtDesc(UUID applicationId);
}
