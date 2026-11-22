package com.digitalloan.document;

import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface DocumentReviewEventRepository extends JpaRepository<DocumentReviewEvent, UUID> {
    List<DocumentReviewEvent> findByDocumentIdOrderByCreatedAtDesc(UUID documentId);
}
