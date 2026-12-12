package com.digitalloan.document;

import com.digitalloan.events.WorkflowEventTopics;
import org.apache.kafka.clients.admin.NewTopic;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.TopicBuilder;

@Configuration
public class KafkaTopicConfiguration {
    @Bean
    NewTopic documentWorkflowChangedTopic() {
        return TopicBuilder.name(WorkflowEventTopics.DOCUMENT_WORKFLOW_CHANGED)
            .partitions(3)
            .replicas(1)
            .config("min.insync.replicas", "1")
            .build();
    }
}
