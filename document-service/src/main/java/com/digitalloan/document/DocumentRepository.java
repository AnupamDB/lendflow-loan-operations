package com.digitalloan.document;

import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DocumentRepository extends JpaRepository<DocumentRecord, UUID> {
    List<DocumentRecord> findByApplicationIdOrderByUploadedAtAsc(UUID applicationId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select document from DocumentRecord document where document.id = :id")
    Optional<DocumentRecord> findByIdForUpdate(@Param("id") UUID id);

    @Query("select distinct document.applicationId from DocumentRecord document")
    List<UUID> findDistinctApplicationIds();
}
