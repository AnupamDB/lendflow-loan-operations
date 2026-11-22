package com.digitalloan.document;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface DocumentScreeningEventRepository extends JpaRepository<DocumentScreeningEvent, UUID> {
    List<DocumentScreeningEvent> findByDocumentIdOrderByCreatedAtDesc(UUID documentId);
    List<DocumentScreeningEvent> findAllByOrderByCreatedAtDesc();
}
