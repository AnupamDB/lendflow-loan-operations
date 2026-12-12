package com.digitalloan.document;

import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

public interface DocumentWorkflowOutboxRepository extends JpaRepository<DocumentWorkflowOutbox, Long> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
        select event from DocumentWorkflowOutbox event
        where event.publishedAt is null
          and event.nextAttemptAt <= :now
          and (event.lockedUntil is null or event.lockedUntil <= :now)
        order by event.id
        """)
    List<DocumentWorkflowOutbox> findDispatchable(
        @Param("now") Instant now,
        Pageable pageable
    );

    boolean existsByApplicationIdAndBootstrapSnapshotTrue(UUID applicationId);
}
