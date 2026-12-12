package com.digitalloan.application.domain;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ApplicationDocumentWorkflowStateRepository extends JpaRepository<ApplicationDocumentWorkflowState, UUID> {
    Optional<ApplicationDocumentWorkflowState> findByApplicationIdAndDocumentId(UUID applicationId, UUID documentId);
    List<ApplicationDocumentWorkflowState> findByApplicationIdOrderByDocumentIdAsc(UUID applicationId);
}
