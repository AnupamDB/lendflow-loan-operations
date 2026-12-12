import React, { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

type LoanType = "HOME" | "PERSONAL" | "BUSINESS";
type LoanStatus = "DRAFT" | "SUBMITTED" | "DOCUMENTS_PENDING" | "UNDER_REVIEW" | "APPROVED" | "REJECTED";
type LoanApplication = {
  id: string;
  loanType: LoanType;
  applicantName: string;
  requestedAmount: number;
  tenureMonths: number;
  status: LoanStatus;
  statusMessage?: string;
  actionRequired?: boolean;
  manualStatusOverride?: boolean;
  createdAt: string;
  updatedAt: string;
  loanPurpose?: string;
  monthlyIncome?: number;
  employmentType?: string;
  propertyAddress?: string;
  propertyValue?: number;
  businessName?: string;
  gstNumber?: string;
};
type LoanDocument = {
  id: string;
  applicationId: string;
  documentType: string;
  fileName: string;
  size: number;
  status: string;
  issue?: string;
  reviewMode: string;
  uploadedAt: string;
};
type ApplicationUpdate = { id: string; status: LoanStatus; message?: string; actionRequired?: boolean; source?: "SYSTEM" | "AUTOMATIC" | "MANUAL" | "LEGACY"; createdAt: string };
type DocumentReview = { id: string; status: string; issue?: string; reviewMode: string; createdAt: string };
type DocumentScreening = {
  id: string;
  provider: string;
  modelId: string;
  redactionApplied: boolean;
  suspicious: boolean;
  severity: "NONE" | "LOW" | "MEDIUM" | "HIGH";
  findingCodes: string[];
  evidencePages: number[];
  employeeReviewStatus: "PENDING" | "CONFIRMED" | "NOT_SUSPICIOUS";
  employeeReviewNote?: string;
  employeeReviewedAt?: string;
  documentTypeMatch: "MATCH" | "MISMATCH" | "UNCERTAIN";
  legibility: "CLEAR" | "PARTIAL" | "UNREADABLE";
  recommendation: "READY_FOR_HUMAN_REVIEW" | "REQUEST_BETTER_COPY" | "MANUAL_REVIEW";
  issueCodes: string[];
  pagesAnalyzed: number;
  totalPages: number;
  createdAt: string;
};
type ScreeningFinding = { document: LoanDocument; screening: DocumentScreening };
type DocumentRequirement = { id: string; title: string; description: string; optional?: boolean };
type ScreeningStatus = { configured: boolean; redactionReady: boolean; message: string; policy: string; piiHandling: string; model: string; provider: string };

const API = "http://localhost:8080";
const commonDocuments: DocumentRequirement[] = [
  { id: "PAN", title: "PAN card", description: "Applicant PAN card" },
  { id: "IDENTITY_ADDRESS", title: "Identity and address proof", description: "Aadhaar, passport, voter ID, or other accepted proof" },
  { id: "BANK_STATEMENTS", title: "Bank statements", description: "Latest 6 months of bank statements" },
];
const loanDocuments: Record<LoanType, DocumentRequirement[]> = {
  PERSONAL: [
    ...commonDocuments,
    { id: "SALARY_SLIPS", title: "Salary slips", description: "Latest 3 months of salary slips" },
    { id: "EMPLOYMENT_PROOF", title: "Employment proof", description: "Employment ID, offer letter, or employer certificate" },
  ],
  HOME: [
    ...commonDocuments,
    { id: "INCOME_PROOF", title: "Income proof", description: "Income-tax returns or other income proof (manual review)" },
    { id: "SALARY_SLIPS", title: "Salary slips", description: "Multiple recent salary slips, if applicable", optional: true },
    { id: "PROPERTY_DOCUMENTS", title: "Property documents", description: "Sale agreement, title papers, or allotment letter" },
    { id: "PROPERTY_VALUATION", title: "Property valuation", description: "Valuation report, if available", optional: true },
  ],
  BUSINESS: [
    ...commonDocuments,
    { id: "BUSINESS_REGISTRATION", title: "Business registration", description: "Certificate of incorporation, partnership deed, or shop licence" },
    { id: "GST_RETURNS", title: "GST returns", description: "Latest 12 months of GST returns, if applicable", optional: true },
    { id: "FINANCIAL_STATEMENTS", title: "Financial statements", description: "Latest 2 years of financial statements" },
  ],
};
const statusLabels: Record<LoanStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  DOCUMENTS_PENDING: "Documents pending",
  UNDER_REVIEW: "Under review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
};

function App() {
  const [applications, setApplications] = useState<LoanApplication[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [documents, setDocuments] = useState<LoanDocument[]>([]);
  const [updates, setUpdates] = useState<ApplicationUpdate[]>([]);
  const [documentReviews, setDocumentReviews] = useState<Record<string, DocumentReview[]>>({});
  const [documentScreenings, setDocumentScreenings] = useState<Record<string, DocumentScreening[]>>({});
  const [screeningFindings, setScreeningFindings] = useState<ScreeningFinding[]>([]);
  const [findingNotes, setFindingNotes] = useState<Record<string, string>>({});
  const [screening, setScreening] = useState<ScreeningStatus | null>(null);
  const [workspaceView, setWorkspaceView] = useState<"APPLICATIONS" | "FINDINGS">("APPLICATIONS");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [loanType, setLoanType] = useState<LoanType>("PERSONAL");
  const [applicantName, setApplicantName] = useState("");
  const [requestedAmount, setRequestedAmount] = useState("100000");
  const [tenureMonths, setTenureMonths] = useState("24");
  const [loanPurpose, setLoanPurpose] = useState("");
  const [monthlyIncome, setMonthlyIncome] = useState("");
  const [employmentType, setEmploymentType] = useState("SALARIED");
  const [propertyAddress, setPropertyAddress] = useState("");
  const [propertyValue, setPropertyValue] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [gstNumber, setGstNumber] = useState("");
  const [statusDraft, setStatusDraft] = useState<LoanStatus>("DOCUMENTS_PENDING");
  const [statusMessage, setStatusMessage] = useState("");
  const [actionRequired, setActionRequired] = useState(false);
  const [reviewIssues, setReviewIssues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const selectedApplication = applications.find((application) => application.id === selectedId);
  const documentsByType = useMemo(() => {
    const grouped = new Map<string, LoanDocument[]>();
    documents.forEach((document) => {
      grouped.set(document.documentType, [...(grouped.get(document.documentType) ?? []), document]);
    });
    return grouped;
  }, [documents]);
  const visibleApplications = applications.filter((application) => {
    const matchesText = `${application.applicantName} ${application.id} ${application.loanType}`.toLowerCase().includes(search.toLowerCase());
    const matchesFilter = filter === "ALL" || (filter === "ACTION_REQUIRED" ? application.actionRequired : application.status === filter);
    return matchesText && matchesFilter;
  });
  const counts = {
    total: applications.length,
    review: applications.filter((application) => application.status === "UNDER_REVIEW").length,
    documents: applications.filter((application) => application.status === "DOCUMENTS_PENDING").length,
    action: applications.filter((application) => application.actionRequired).length,
  };
  const requirements = selectedApplication ? loanDocuments[selectedApplication.loanType] : [];

  const loadApplications = useCallback(async () => {
    const response = await fetch(`${API}/api/applications`);
    if (!response.ok) throw new Error("Unable to load the application queue.");
    const items: LoanApplication[] = await response.json();
    setApplications(items);
    setSelectedId((current) => current && items.some((item) => item.id === current) ? current : items[0]?.id ?? "");
    setError((current) => current.startsWith("Unable to load the application") || current.startsWith("Unable to refresh") ? "" : current);
  }, []);

  const loadCase = useCallback(async (applicationId: string) => {
    const [documentsResponse, updatesResponse] = await Promise.all([
      fetch(`${API}/api/documents?applicationId=${encodeURIComponent(applicationId)}`),
      fetch(`${API}/api/applications/${applicationId}/updates`),
    ]);
    if (!documentsResponse.ok || !updatesResponse.ok) throw new Error("Unable to load the application file.");
    const [nextDocuments, nextUpdates]: [LoanDocument[], ApplicationUpdate[]] = await Promise.all([
      documentsResponse.json(),
      updatesResponse.json(),
    ]);
    setDocuments(nextDocuments);
    setUpdates(nextUpdates);
    const reviewEntries = await Promise.all(nextDocuments.map(async (document) => {
      const [reviewsResponse, screeningsResponse] = await Promise.all([
        fetch(`${API}/api/documents/${document.id}/reviews`),
        fetch(`${API}/api/documents/${document.id}/screenings`),
      ]);
      if (!reviewsResponse.ok) throw new Error(`Unable to load review history for ${document.fileName}.`);
      if (!screeningsResponse.ok) throw new Error(`Unable to load screening history for ${document.fileName}.`);
      return [
        document.id,
        await reviewsResponse.json() as DocumentReview[],
        await screeningsResponse.json() as DocumentScreening[],
      ] as const;
    }));
    setDocumentReviews(Object.fromEntries(reviewEntries.map(([id, reviews]) => [id, reviews])));
    setDocumentScreenings(Object.fromEntries(reviewEntries.map(([id, , screenings]) => [id, screenings])));
  }, []);

  const loadScreeningFindings = useCallback(async () => {
    const response = await fetch(`${API}/api/documents/screening-findings`);
    if (!response.ok) throw new Error("Unable to load financial document screening results.");
    setScreeningFindings(await response.json() as ScreeningFinding[]);
  }, []);

  useEffect(() => {
    loadApplications().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load applications."));
    fetch(`${API}/api/intelligence/document-screening/status`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to check document screening status.");
        setScreening(await response.json());
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to check screening status."));
    const timer = window.setInterval(() => {
      loadApplications().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to refresh applications."));
    }, 10000);
    return () => window.clearInterval(timer);
  }, [loadApplications]);

  useEffect(() => {
    if (!selectedId) {
      setDocuments([]);
      setUpdates([]);
      setDocumentReviews({});
      setDocumentScreenings({});
      return;
    }
    loadCase(selectedId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load the application file."));
    const timer = window.setInterval(() => {
      loadCase(selectedId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to refresh the application file."));
    }, 10000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadCase]);

  useEffect(() => {
    if (workspaceView !== "FINDINGS") return;
    loadScreeningFindings().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to load financial document screening results."));
    const timer = window.setInterval(() => {
      loadScreeningFindings().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to refresh financial document screening results."));
    }, 10000);
    return () => window.clearInterval(timer);
  }, [workspaceView, loadScreeningFindings]);

  useEffect(() => {
    if (!selectedApplication) return;
    setStatusDraft(selectedApplication.status);
    setStatusMessage(selectedApplication.statusMessage ?? "");
    setActionRequired(selectedApplication.actionRequired ?? false);
  }, [selectedApplication]);

  async function createApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    const body = {
      loanType,
      applicantName,
      requestedAmount: Number(requestedAmount),
      tenureMonths: Number(tenureMonths),
      loanPurpose,
      monthlyIncome: monthlyIncome ? Number(monthlyIncome) : null,
      employmentType: loanType === "PERSONAL" ? employmentType : null,
      propertyAddress: loanType === "HOME" ? propertyAddress : null,
      propertyValue: propertyValue ? Number(propertyValue) : null,
      businessName: loanType === "BUSINESS" ? businessName : null,
      gstNumber: loanType === "BUSINESS" ? gstNumber : null,
    };
    try {
      const response = await fetch(`${API}/api/applications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Unable to create the loan application.");
      const created: LoanApplication = await response.json();
      await loadApplications();
      setSelectedId(created.id);
      setShowCreateForm(false);
      setMessage(`Application opened for ${created.applicantName}.`);
      setApplicantName("");
      setLoanPurpose("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create the application.");
    } finally {
      setBusy(false);
    }
  }

  async function uploadDocument(documentType: string, event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0 || !selectedApplication) return;
    const oversizedFiles = files.filter((file) => file.size > 10 * 1024 * 1024);
    if (oversizedFiles.length > 0) {
      setError(`Each document must be smaller than 10 MB. Too large: ${oversizedFiles.map((file) => file.name).join(", ")}.`);
      return;
    }
    setBusy(true);
    setError("");
    let uploaded = 0;
    const failed: string[] = [];
    try {
      for (const file of files) {
        const formData = new FormData();
        formData.append("applicationId", selectedApplication.id);
        formData.append("documentType", documentType);
        formData.append("file", file);
        try {
          const response = await fetch(`${API}/api/documents`, { method: "POST", body: formData });
          if (!response.ok) {
            const problem = await response.json() as { message?: string; detail?: string };
            throw new Error(problem.message ?? problem.detail ?? "Upload failed.");
          }
          uploaded += 1;
        } catch (cause) {
          failed.push(`${file.name}: ${cause instanceof Error ? cause.message : "Upload failed."}`);
        }
      }
      if (uploaded > 0) {
        await loadCase(selectedApplication.id);
        await loadApplications();
        setMessage(`${uploaded} ${uploaded === 1 ? "file" : "files"} uploaded to the application file.`);
      }
      if (failed.length > 0) setError(`Some files were not uploaded: ${failed.join(" ")}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to refresh the application after upload.");
    } finally {
      setBusy(false);
    }
  }

  async function reviewDocument(document: LoanDocument, status: "APPROVED" | "NEEDS_REUPLOAD") {
    const issue = reviewIssues[document.id]?.trim() ?? "";
    if (status === "NEEDS_REUPLOAD" && !issue) {
      setError("Enter a reason before requesting a replacement document.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/api/documents/${document.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, issue: status === "APPROVED" ? null : issue, reviewMode: "MANUAL_PRIVATE" }),
      });
      if (!response.ok) {
        const problem = await response.json() as { message?: string; detail?: string };
        throw new Error(problem.message ?? problem.detail ?? "Unable to save the document review.");
      }
      await loadCase(document.applicationId);
      await loadApplications();
      setMessage(status === "APPROVED" ? `${document.fileName} marked as approved.` : `Replacement requested for ${document.fileName}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the document review.");
    } finally {
      setBusy(false);
    }
  }

  async function screenDocument(document: LoanDocument) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`${API}/api/intelligence/documents/${document.id}/screen`, {
        method: "POST",
      });
      if (!response.ok) {
        const result: { detail?: string } = await response.json();
        throw new Error(result.detail ?? "Qwen document screening failed.");
      }
      await loadCase(document.applicationId);
      await loadScreeningFindings();
      setWorkspaceView("FINDINGS");
      setMessage(`Screening completed for ${document.fileName}. Review the result in Financial document screening.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Qwen document screening failed.");
    } finally {
      setBusy(false);
    }
  }

  async function reviewScreeningFinding(finding: ScreeningFinding, status: "CONFIRMED" | "NOT_SUSPICIOUS") {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/api/documents/${finding.document.id}/screenings/${finding.screening.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, note: findingNotes[finding.screening.id]?.trim() || null }),
      });
      if (!response.ok) {
        const problem = await response.json() as { message?: string; detail?: string };
        throw new Error(problem.message ?? problem.detail ?? "Unable to save the screening review.");
      }
      await loadScreeningFindings();
      await loadCase(finding.document.applicationId);
      setMessage(status === "CONFIRMED" ? "Finding confirmed for follow-up." : "Finding marked not suspicious.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the screening review.");
    } finally {
      setBusy(false);
    }
  }

  async function saveApplicationUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedApplication) return;
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({
        status: statusDraft,
        actionRequired: String(actionRequired),
      });
      if (statusMessage.trim()) params.set("message", statusMessage.trim());
      const response = await fetch(`${API}/api/applications/${selectedApplication.id}/status?${params}`, { method: "PUT" });
      if (!response.ok) throw new Error("Unable to update the application status.");
      await loadApplications();
      await loadCase(selectedApplication.id);
      setMessage("Application status and update saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the application.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="admin-app">
      <header className="admin-topbar">
        <div className="admin-brand"><span className="brand-mark">DL</span><span>Digital Lending <small>OPERATIONS</small></span></div>
        <div className="topbar-right"><span className="system-state"><i /> Local workspace</span><span className="employee-avatar">BE</span><span className="employee-label">Bank employee</span></div>
      </header>

      <div className="admin-content">
        <section className="admin-heading">
          <div><p className="eyebrow dark-eyebrow">Loan operations</p><h1>Application workspace</h1><p>Manage applicant files, review documents, and keep every decision visible.</p></div>
          <button className="admin-primary" onClick={() => setShowCreateForm((shown) => !shown)}>{showCreateForm ? "Close form" : "+ New application"}</button>
        </section>

        <nav className="workspace-tabs" aria-label="Workspace sections">
          <button className={workspaceView === "APPLICATIONS" ? "workspace-tab-active" : ""} onClick={() => setWorkspaceView("APPLICATIONS")}>Applications</button>
          <button className={workspaceView === "FINDINGS" ? "workspace-tab-active" : ""} onClick={() => setWorkspaceView("FINDINGS")}>
            Financial document screening
            {screeningFindings.filter((finding) => finding.screening.suspicious && finding.screening.employeeReviewStatus === "PENDING").length > 0
              && <span>{screeningFindings.filter((finding) => finding.screening.suspicious && finding.screening.employeeReviewStatus === "PENDING").length}</span>}
          </button>
        </nav>

        {error && <div className="admin-alert alert-error" role="alert"><strong>!</strong><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
        {message && <div className="admin-alert alert-success" role="status"><strong>✓</strong><span>{message}</span><button onClick={() => setMessage("")} aria-label="Dismiss message">×</button></div>}

        {workspaceView === "FINDINGS" ? (
          <ScreeningDashboard
            findings={screeningFindings}
            applications={applications}
            notes={findingNotes}
            busy={busy}
            onNoteChange={(id, note) => setFindingNotes((current) => ({ ...current, [id]: note }))}
            onReview={reviewScreeningFinding}
            onOpenApplication={(id) => {
              setSelectedId(id);
              setWorkspaceView("APPLICATIONS");
            }}
          />
        ) : <>
        {showCreateForm && (
          <form className="panel create-panel" onSubmit={createApplication}>
            <div className="panel-heading"><div><p className="eyebrow dark-eyebrow">Intake</p><h2>Open a loan application</h2></div><span className="panel-caption">For an applicant assisted by your branch</span></div>
            <div className="intake-grid">
              <label>Applicant name<input value={applicantName} onChange={(event) => setApplicantName(event.target.value)} required /></label>
              <label>Loan product<select value={loanType} onChange={(event) => setLoanType(event.target.value as LoanType)}><option value="PERSONAL">Personal loan</option><option value="HOME">Home loan</option><option value="BUSINESS">Business loan</option></select></label>
              <label>Requested amount (₹)<input type="number" min="1000" value={requestedAmount} onChange={(event) => setRequestedAmount(event.target.value)} required /></label>
              <label>Tenure<select value={tenureMonths} onChange={(event) => setTenureMonths(event.target.value)}>{[12, 24, 36, 48, 60, 84, 120, 180, 240, 300].map((month) => <option value={month} key={month}>{month} months</option>)}</select></label>
              <label className="wide-field">Loan purpose<input value={loanPurpose} onChange={(event) => setLoanPurpose(event.target.value)} required /></label>
              {loanType === "PERSONAL" && <><label>Monthly income (₹)<input type="number" min="0" value={monthlyIncome} onChange={(event) => setMonthlyIncome(event.target.value)} /></label><label>Employment type<select value={employmentType} onChange={(event) => setEmploymentType(event.target.value)}><option value="SALARIED">Salaried</option><option value="SELF_EMPLOYED">Self-employed</option></select></label></>}
              {loanType === "HOME" && <><label>Property address<input value={propertyAddress} onChange={(event) => setPropertyAddress(event.target.value)} /></label><label>Property value (₹)<input type="number" min="0" value={propertyValue} onChange={(event) => setPropertyValue(event.target.value)} /></label></>}
              {loanType === "BUSINESS" && <><label>Business name<input value={businessName} onChange={(event) => setBusinessName(event.target.value)} /></label><label>GST number (optional)<input value={gstNumber} onChange={(event) => setGstNumber(event.target.value)} /></label></>}
            </div>
            <div className="create-actions"><span>Application starts in Documents pending.</span><button className="admin-primary" disabled={busy}>{busy ? "Creating…" : "Create application"}</button></div>
          </form>
        )}

        <section className="metric-grid">
          <Metric label="Total applications" value={counts.total} icon="▤" tone="blue" />
          <Metric label="Documents pending" value={counts.documents} icon="↑" tone="amber" />
          <Metric label="Under review" value={counts.review} icon="◷" tone="violet" />
          <Metric label="Action required" value={counts.action} icon="!" tone="red" />
        </section>

        <section className="operations-grid">
          <aside className="panel queue-panel">
            <div className="queue-heading"><div><h2>Application queue</h2><span>{visibleApplications.length} applications</span></div><button className="refresh-button" title="Refresh queue" onClick={() => loadApplications().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to refresh queue."))}>↻</button></div>
            <label className="search-field"><span>⌕</span><input aria-label="Search applications" placeholder="Search applicant or reference" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <div className="queue-filters">
              <button className={filter === "ALL" ? "filter-active" : ""} onClick={() => setFilter("ALL")}>All</button>
              <button className={filter === "DOCUMENTS_PENDING" ? "filter-active" : ""} onClick={() => setFilter("DOCUMENTS_PENDING")}>Documents</button>
              <button className={filter === "UNDER_REVIEW" ? "filter-active" : ""} onClick={() => setFilter("UNDER_REVIEW")}>Review</button>
              <button className={filter === "ACTION_REQUIRED" ? "filter-active" : ""} onClick={() => setFilter("ACTION_REQUIRED")}>Issues</button>
            </div>
            <div className="queue-list">
              {visibleApplications.map((application) => (
                <button className={`queue-item ${selectedId === application.id ? "queue-item-active" : ""}`} key={application.id} onClick={() => setSelectedId(application.id)}>
                  <span className={`queue-avatar avatar-${application.loanType.toLowerCase()}`}>{application.applicantName.slice(0, 1).toUpperCase()}</span>
                  <span className="queue-item-info"><strong>{application.applicantName}</strong><small>{application.loanType} · {application.id.slice(0, 8).toUpperCase()}</small><span className={`queue-status status-${application.actionRequired ? "issue" : application.status.toLowerCase()}`}>{application.actionRequired ? "Action required" : statusLabels[application.status]}</span></span>
                  <span className="queue-chevron">›</span>
                </button>
              ))}
              {visibleApplications.length === 0 && <div className="queue-empty">No applications match this filter.</div>}
            </div>
          </aside>

          <section className="case-workspace">
            {selectedApplication ? (
              <>
                <section className="panel case-summary">
                  <div className="case-summary-main">
                    <span className={`case-avatar avatar-${selectedApplication.loanType.toLowerCase()}`}>{selectedApplication.applicantName.slice(0, 1).toUpperCase()}</span>
                    <div><p className="eyebrow dark-eyebrow">{selectedApplication.loanType} loan · {selectedApplication.id.slice(0, 8).toUpperCase()}</p><h2>{selectedApplication.applicantName}</h2><span>Opened {new Date(selectedApplication.createdAt).toLocaleDateString()}</span></div>
                  </div>
                  <span className={`status-pill ${selectedApplication.actionRequired ? "status-action_required" : `status-${selectedApplication.status.toLowerCase()}`}`}>{selectedApplication.actionRequired ? "Action required" : statusLabels[selectedApplication.status]}</span>
                </section>

                <section className="panel loan-detail-panel">
                  <div className="panel-heading"><div><p className="eyebrow dark-eyebrow">Applicant file</p><h2>Loan details</h2></div><strong className="loan-amount">₹{selectedApplication.requestedAmount.toLocaleString("en-IN")}</strong></div>
                  <div className="detail-grid">
                    <Detail label="Loan product" value={`${selectedApplication.loanType} loan`} />
                    <Detail label="Tenure" value={`${selectedApplication.tenureMonths} months`} />
                    <Detail label="Purpose" value={selectedApplication.loanPurpose || "Not provided"} />
                    <Detail label="Monthly income" value={selectedApplication.monthlyIncome ? `₹${selectedApplication.monthlyIncome.toLocaleString("en-IN")}` : "Not provided"} />
                    {selectedApplication.employmentType && <Detail label="Employment" value={selectedApplication.employmentType.replace(/_/g, " ")} />}
                    {selectedApplication.businessName && <Detail label="Business" value={selectedApplication.businessName} />}
                    {selectedApplication.gstNumber && <Detail label="GST number" value={selectedApplication.gstNumber} />}
                    {selectedApplication.propertyAddress && <Detail label="Property address" value={selectedApplication.propertyAddress} />}
                    {selectedApplication.propertyValue && <Detail label="Property value" value={`₹${selectedApplication.propertyValue.toLocaleString("en-IN")}`} />}
                  </div>
                </section>

                <section className="panel document-review-panel">
                  <div className="panel-heading document-heading"><div><p className="eyebrow dark-eyebrow">File handling</p><h2>Required documents</h2><span>Upload and review against the {selectedApplication.loanType.toLowerCase()} loan checklist.</span></div><span className="document-total">{documents.length} uploaded</span></div>
                  <div className="scanner-notice">
                    <span className="scanner-icon">AI</span>
                    <div><strong>{screening?.configured ? "Hosted Qwen configured" : "Safe Qwen screening is unavailable"}</strong><p>{screening?.message ?? "Checking hosted Qwen and local redaction readiness."} Provider availability is checked when screening runs. Only bank statements and salary slips can be screened. OCR redaction is fallible; review the original document and use manual review whenever uncertain. Flags are suggestions only; employees make every decision.</p></div>
                    <span className="human-badge">HITL</span>
                  </div>
                  <div className="document-review-list">
                    {requirements.map((requirement) => {
                      const matching = documentsByType.get(requirement.id) ?? [];
                      const latest = matching[matching.length - 1];
                      const allowsMultiple = requirement.id === "BANK_STATEMENTS" || requirement.id === "SALARY_SLIPS";
                      return (
                        <article className="admin-document" key={requirement.id}>
                          <div className="document-main-row">
                            <span className={`document-state ${latest?.status === "APPROVED" ? "doc-approved" : latest?.status === "NEEDS_REUPLOAD" ? "doc-issue" : latest ? "doc-received" : ""}`}>{latest?.status === "APPROVED" ? "✓" : latest?.status === "NEEDS_REUPLOAD" ? "!" : latest ? "•" : "↑"}</span>
                            <div className="admin-document-info"><strong>{requirement.title}{requirement.optional && <em>Optional</em>}</strong><small>{matching.length > 1 ? `${matching.length} files uploaded · ` : ""}{latest ? `${latest.fileName} · ${formatSize(latest.size)} · ${latest.status.replace(/_/g, " ").toLowerCase()}` : requirement.description}</small></div>
                            {latest && <a className="download-link" href={`${API}/api/documents/${latest.id}/content`}>Download</a>}
                            <label className="staff-upload">{allowsMultiple ? "Add files" : latest ? "Upload new" : "Upload file"}<input type="file" accept=".pdf,.png,.jpg,.jpeg" multiple={allowsMultiple} disabled={busy} onChange={(event) => uploadDocument(requirement.id, event)} aria-label={`Upload ${requirement.title}`} /></label>
                          </div>
                          {matching.map((document) => (
                            <div className="review-box" key={document.id}>
                              <div className="review-box-top"><span>Employee review</span><span className="private-badge">Manual / private</span></div>
                              {document.issue && <p className="review-issue">Issue: {document.issue}</p>}
                              {screening?.configured && ["BANK_STATEMENTS", "SALARY_SLIPS"].includes(document.documentType) && <div className="screening-control">
                                <span className="screening-privacy">Local OCR masks non-financial text before sending the reconstructed page to hosted Qwen.</span>
                                <button className="screen-button" disabled={busy} onClick={() => screenDocument(document)}>
                                  {busy ? "Screening…" : "Analyze redacted copy"}
                                </button>
                              </div>}
                              {(documentScreenings[document.id] ?? []).filter((result) => result.redactionApplied).map((result) => (
                                <div className="screening-result" key={result.id}>
                                  <strong>{result.suspicious ? `Possible concern · ${result.severity.toLowerCase()} priority` : "No suspicious pattern flagged"}</strong>
                                  <span>{result.findingCodes.map(findingLabel).join(", ")} · Legibility: {result.legibility.toLowerCase()} · Pages: {result.pagesAnalyzed}/{result.totalPages}</span>
                                  <small>{result.modelId} · {new Date(result.createdAt).toLocaleString()} · employee review required</small>
                                  <button className="text-button" onClick={() => setWorkspaceView("FINDINGS")}>Open financial screening dashboard</button>
                                </div>
                              ))}
                              <div className="review-controls">
                                <input aria-label={`Issue for ${document.fileName}`} placeholder="Reason if requesting a replacement" value={reviewIssues[document.id] ?? ""} onChange={(event) => setReviewIssues((current) => ({ ...current, [document.id]: event.target.value }))} />
                                <button className="approve-button" disabled={busy || document.status === "APPROVED"} onClick={() => reviewDocument(document, "APPROVED")}>Approve</button>
                                <button className="request-button" disabled={busy} onClick={() => reviewDocument(document, "NEEDS_REUPLOAD")}>Request replacement</button>
                              </div>
                              {(documentReviews[document.id] ?? []).length > 0 && <div className="review-history">{documentReviews[document.id].map((review) => <span key={review.id}>{review.status.replace(/_/g, " ")} · {new Date(review.createdAt).toLocaleString()}</span>)}</div>}
                            </div>
                          ))}
                        </article>
                      );
                    })}
                  </div>
                  <p className="upload-footnote">PDF, JPG, or PNG · 10 MB maximum per file. Development storage is local.</p>
                </section>

                <section className="bottom-grid">
                  <form className="panel status-editor" onSubmit={saveApplicationUpdate}>
                    <div className="panel-heading"><div><p className="eyebrow dark-eyebrow">Application tracking</p><h2>Update application</h2></div><span className={`tracking-mode ${selectedApplication.manualStatusOverride ? "tracking-manual" : ""}`}>{selectedApplication.manualStatusOverride ? "Manual correction active" : "Automatic tracking"}</span></div>
                    <p className="tracking-help">{selectedApplication.manualStatusOverride ? "Your correction stays in place until a required document changes." : "Required document uploads and reviews update this status automatically. You can correct it below."}</p>
                    <label>Application status<select value={statusDraft} onChange={(event) => setStatusDraft(event.target.value as LoanStatus)}>{Object.entries(statusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}</select></label>
                    <label>Update for the case file<textarea value={statusMessage} onChange={(event) => setStatusMessage(event.target.value)} placeholder="Add a note about this status change" rows={3} /></label>
                    <label className="action-toggle"><input type="checkbox" checked={actionRequired} onChange={(event) => setActionRequired(event.target.checked)} /><span><strong>Flag as action required</strong><small>Make an issue visible in the queue and case file.</small></span></label>
                    <button className="admin-primary" disabled={busy}>Save update</button>
                  </form>
                  <section className="panel activity-panel">
                    <div className="panel-heading"><div><p className="eyebrow dark-eyebrow">Audit trail</p><h2>Application activity</h2></div><span className="auto-refresh">Live · 10 sec</span></div>
                    {updates.length === 0 ? <p className="no-activity">No application updates have been recorded.</p> : <div className="activity-list">{updates.map((update, index) => <div className={`activity-item ${update.actionRequired ? "activity-issue" : ""}`} key={update.id}><span className="activity-marker">{update.actionRequired ? "!" : index === 0 ? "●" : "✓"}</span><div><strong>{update.source === "AUTOMATIC" ? "Automatic tracking · " : update.source === "SYSTEM" ? "System · " : update.source === "MANUAL" ? "Employee · " : ""}{update.actionRequired ? "Action required" : statusLabels[update.status]}</strong>{update.message && <p>{update.message}</p>}<time>{new Date(update.createdAt).toLocaleString()}</time></div></div>)}</div>}
                  </section>
                </section>
              </>
            ) : (
              <section className="panel no-case"><span>DL</span><h2>Select an application</h2><p>Choose an applicant from the queue, or open a new application to start a case file.</p><button className="admin-primary" onClick={() => setShowCreateForm(true)}>+ New application</button></section>
            )}
          </section>
        </section>
        </>}
        <footer className="admin-footer">Digital Lending Operations <span>·</span> Internal employee workspace <span>·</span> Development build — authentication not enabled</footer>
      </div>
    </main>
  );
}

const findingLabels: Record<string, string> = {
  POSSIBLE_DUPLICATE_TRANSACTION: "Possible duplicate transaction",
  IRREGULAR_INCOME_PATTERN: "Irregular income pattern",
  UNEXPLAINED_LARGE_TRANSACTION: "Unexplained large transaction",
  STATEMENT_PERIOD_GAP: "Statement period gap",
  SALARY_AMOUNT_VARIATION: "Salary amount variation",
  PAYSLIP_ARITHMETIC_MISMATCH: "Payslip arithmetic mismatch",
  INCONSISTENT_DOCUMENT_PERIOD: "Inconsistent document period",
  UNCLEAR_OR_UNVERIFIABLE: "Unclear or unverifiable",
  NO_SUSPICIOUS_INDICATORS: "No suspicious indicators",
};

function findingLabel(code: string) {
  return findingLabels[code] ?? "Other item for employee review";
}

function ScreeningDashboard({
  findings,
  applications,
  notes,
  busy,
  onNoteChange,
  onReview,
  onOpenApplication,
}: {
  findings: ScreeningFinding[];
  applications: LoanApplication[];
  notes: Record<string, string>;
  busy: boolean;
  onNoteChange: (id: string, note: string) => void;
  onReview: (finding: ScreeningFinding, status: "CONFIRMED" | "NOT_SUSPICIOUS") => void;
  onOpenApplication: (id: string) => void;
}) {
  const suspicious = findings.filter((finding) => finding.screening.suspicious);
  const pending = suspicious.filter((finding) => finding.screening.employeeReviewStatus === "PENDING");
  return (
    <section className="screening-dashboard">
      <div className="screening-dashboard-heading">
        <div><p className="eyebrow dark-eyebrow">Human-in-the-loop review</p><h2>Financial document screening</h2><p>Qwen flags are preliminary suggestions from locally redacted bank statements and salary slips. They are not fraud findings or lending decisions.</p></div>
        <span className="auto-refresh">Live · 10 sec</span>
      </div>
      <div className="finding-metrics">
        <article className="panel"><small>Documents screened</small><strong>{findings.length}</strong></article>
        <article className="panel"><small>Possible concerns</small><strong>{suspicious.length}</strong></article>
        <article className="panel"><small>Awaiting employee review</small><strong>{pending.length}</strong></article>
      </div>
      {findings.length === 0 ? (
        <div className="panel finding-empty"><span>AI</span><h3>No screening results yet</h3><p>Run a redacted analysis from a bank statement or salary slip in an application file. Results and any possible concerns will appear here.</p></div>
      ) : (
        <div className="finding-list">
          {findings.map(({ document, screening: result }) => {
            const application = applications.find((item) => item.id === document.applicationId);
            return (
              <article className={`panel finding-card ${result.suspicious ? "finding-card-flagged" : ""}`} key={result.id}>
                <div className="finding-card-heading">
                  <div><p className="eyebrow dark-eyebrow">{document.documentType === "BANK_STATEMENTS" ? "Bank statement" : "Salary slip"} · {application?.loanType ?? "Loan"} loan</p><h3>{result.suspicious ? `Possible concern · ${result.severity.toLowerCase()} priority` : "No suspicious pattern flagged"}</h3></div>
                  <span className={`finding-status ${result.suspicious ? `finding-${result.severity.toLowerCase()}` : "finding-clear"}`}>{result.employeeReviewStatus.replace(/_/g, " ")}</span>
                </div>
                <div className="finding-details">
                  <div><small>Applicant / application</small><strong>{application?.applicantName ?? document.applicationId.slice(0, 8).toUpperCase()} · {document.applicationId.slice(0, 8).toUpperCase()}</strong></div>
                  <div><small>Document</small><strong>{document.fileName}</strong></div>
                  <div><small>Analysis</small><strong>{result.findingCodes.map(findingLabel).join(", ")}</strong></div>
                  <div><small>Evidence pages</small><strong>{result.evidencePages.length ? result.evidencePages.join(", ") : "No specific page identified"} · {result.pagesAnalyzed}/{result.totalPages} pages analyzed</strong></div>
                </div>
                <div className="finding-card-footer">
                  <span>{result.modelId} · {new Date(result.createdAt).toLocaleString()} · legibility {result.legibility.toLowerCase()}</span>
                  <div>
                    <a className="download-link" href={`${API}/api/documents/${document.id}/content`}>Download original</a>
                    <button className="text-button" onClick={() => onOpenApplication(document.applicationId)}>Open application</button>
                  </div>
                </div>
                {result.employeeReviewNote && <p className="finding-review-note">Employee note: {result.employeeReviewNote}</p>}
                {result.suspicious && result.employeeReviewStatus === "PENDING" && (
                  <div className="finding-review-actions">
                    <input
                      aria-label={`Employee note for ${document.fileName}`}
                      placeholder="Optional employee review note"
                      value={notes[result.id] ?? ""}
                      onChange={(event) => onNoteChange(result.id, event.target.value)}
                    />
                    <button className="approve-button" disabled={busy} onClick={() => onReview({ document, screening: result }, "CONFIRMED")}>Confirm concern</button>
                    <button className="request-button" disabled={busy} onClick={() => onReview({ document, screening: result }, "NOT_SUSPICIOUS")}>Mark not suspicious</button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function Metric({ label, value, icon, tone }: { label: string; value: number; icon: string; tone: string }) {
  return <article className="panel metric-card"><span className={`metric-icon metric-${tone}`}>{icon}</span><div><small>{label}</small><strong>{value}</strong></div></article>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="detail-cell"><small>{label}</small><strong>{value}</strong></div>;
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
