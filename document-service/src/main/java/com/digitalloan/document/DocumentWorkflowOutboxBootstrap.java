package com.digitalloan.document;

import com.digitalloan.events.DocumentWorkflowChangedEvent;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.util.List;

@Component
public class DocumentWorkflowOutboxBootstrap implements ApplicationRunner {
    private static final Logger logger = LoggerFactory.getLogger(DocumentWorkflowOutboxBootstrap.class);

    private final DocumentRepository documentRepository;
    private final DocumentWorkflowOutboxService outboxService;

    public DocumentWorkflowOutboxBootstrap(
        DocumentRepository documentRepository,
        DocumentWorkflowOutboxService outboxService
    ) {
        this.documentRepository = documentRepository;
        this.outboxService = outboxService;
    }

    @Override
    public void run(ApplicationArguments args) {
        int queued = 0;
        for (var applicationId : documentRepository.findDistinctApplicationIds()) {
            List<DocumentWorkflowChangedEvent.DocumentWorkflowItem> snapshot =
                documentRepository.findByApplicationIdOrderByUploadedAtAsc(applicationId).stream()
                    .map(document -> new DocumentWorkflowChangedEvent.DocumentWorkflowItem(
                        document.getId(),
                        document.getDocumentType(),
                        document.getStatus(),
                        document.getWorkflowVersion()
                    ))
                    .toList();
            if (outboxService.enqueueBootstrapIfMissing(applicationId, snapshot)) queued++;
        }
        if (queued > 0) logger.info("Queued {} document workflow bootstrap snapshot(s).", queued);
    }
}
