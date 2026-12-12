package com.digitalloan.events;

public final class WorkflowEventTopics {
    public static final String DOCUMENT_WORKFLOW_CHANGED = "loan.document.workflow.changed";
    public static final String DOCUMENT_WORKFLOW_CHANGED_DLT = DOCUMENT_WORKFLOW_CHANGED + ".DLT";
    public static final int SCHEMA_VERSION = 1;

    private WorkflowEventTopics() {}
}
