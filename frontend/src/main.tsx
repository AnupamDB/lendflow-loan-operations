import React, { ChangeEvent, FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

type LoanType = "HOME" | "PERSONAL" | "BUSINESS";
type LoanStatus = "DRAFT" | "SUBMITTED" | "DOCUMENTS_PENDING" | "UNDER_REVIEW" | "APPROVED" | "REJECTED";
type Severity = "NONE" | "LOW" | "MEDIUM" | "HIGH";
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
type EvidenceDetail = { code: string; severity: "LOW" | "MEDIUM" | "HIGH"; pages: number[]; message: string };
type DocumentScreening = {
  id: string;
  provider: string;
  modelId: string;
  redactionApplied: boolean;
  suspicious: boolean;
  severity: Severity;
  findingCodes: string[];
  evidencePages: number[];
  analysisMode: "HOSTED_REDACTED" | "LOCAL_RULES";
  evidenceDetails: EvidenceDetail[];
  employeeReviewStatus: "PENDING" | "CONFIRMED" | "NOT_SUSPICIOUS" | "SUPERSEDED";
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
type CaseTab = "DOCUMENTS" | "FLAGS" | "DETAILS";
type QueueFilter = "ALL" | "DOCUMENTS_PENDING" | "UNDER_REVIEW" | "ACTION_REQUIRED" | "FLAGGED";
type ReviewFilter = "PENDING" | "CONFIRMED" | "NOT_SUSPICIOUS" | "CLEAN" | "ALL";
type Toast = { id: number; kind: "success" | "error"; text: string };
type Preview = { document: LoanDocument; page?: number };

const API = "http://localhost:8080";
const FINANCIAL_TYPES = ["BANK_STATEMENTS", "SALARY_SLIPS"];
const SEVERITY_RANK: Record<Severity, number> = { NONE: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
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
const loanTypeLabels: Record<LoanType, string> = { PERSONAL: "Personal loan", HOME: "Home loan", BUSINESS: "Business loan" };
const documentStatusLabels: Record<string, string> = {
  RECEIVED: "Awaiting review",
  APPROVED: "Approved",
  NEEDS_REUPLOAD: "Replacement requested",
  REJECTED: "Rejected",
};
const documentTypeLabels: Record<string, string> = Object.fromEntries(
  Object.values(loanDocuments).flat().map((requirement) => [requirement.id, requirement.title]),
);
const reviewStatusLabels: Record<DocumentScreening["employeeReviewStatus"], string> = {
  PENDING: "Awaiting your review",
  CONFIRMED: "Concern confirmed",
  NOT_SUSPICIOUS: "Marked not suspicious",
  SUPERSEDED: "Replaced by newer run",
};
const findingLabels: Record<string, string> = {
  POSSIBLE_DUPLICATE_TRANSACTION: "Possible duplicate transaction",
  IRREGULAR_INCOME_PATTERN: "Irregular income pattern",
  UNEXPLAINED_LARGE_TRANSACTION: "Unexplained large transaction",
  STATEMENT_PERIOD_GAP: "Document period gap",
  SALARY_AMOUNT_VARIATION: "Salary amount variation",
  PAYSLIP_ARITHMETIC_MISMATCH: "Payslip arithmetic mismatch",
  INCONSISTENT_DOCUMENT_PERIOD: "Inconsistent document period",
  UNCLEAR_OR_UNVERIFIABLE: "Unclear or unverifiable",
  NO_SUSPICIOUS_INDICATORS: "No suspicious indicators",
  BALANCE_MISMATCH: "Running balance mismatch",
  SALARY_CREDIT_NOT_FOUND: "Net pay not found in bank credits",
};

function findingLabel(code: string) {
  return findingLabels[code] ?? "Other item for employee review";
}

function isCurrentScreening(result: DocumentScreening) {
  return (result.redactionApplied || result.analysisMode === "LOCAL_RULES") && result.employeeReviewStatus !== "SUPERSEDED";
}

function isPendingFlag(result: DocumentScreening) {
  return result.suspicious && result.employeeReviewStatus === "PENDING";
}

function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function sortFlags(items: ScreeningFinding[]) {
  return [...items].sort((left, right) =>
    Number(isPendingFlag(right.screening)) - Number(isPendingFlag(left.screening))
    || SEVERITY_RANK[right.screening.severity] - SEVERITY_RANK[left.screening.severity]
    || new Date(right.screening.createdAt).getTime() - new Date(left.screening.createdAt).getTime());
}

function formatInr(value: number) {
  return `₹${value.toLocaleString("en-IN")}`;
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function reference(id: string) {
  return id.slice(0, 8).toUpperCase();
}

async function problemMessage(response: Response, fallback: string) {
  try {
    const problem = await response.json() as { message?: string; detail?: string };
    return problem.detail ?? problem.message ?? fallback;
  } catch {
    return fallback;
  }
}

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
  const [caseTab, setCaseTab] = useState<CaseTab>("DOCUMENTS");
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>("PENDING");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<QueueFilter>("ALL");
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
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const anyBusy = busy !== null;

  const dismissToast = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);
  const notify = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((current) => current.some((toast) => toast.text === text) ? current : [...current.slice(-3), { id, kind, text }]);
    if (kind === "success") window.setTimeout(() => dismissToast(id), 5000);
  }, [dismissToast]);
  const reportError = useCallback((fallback: string) => (cause: unknown) => {
    notify("error", cause instanceof Error ? cause.message : fallback);
  }, [notify]);

  const selectedApplication = applications.find((application) => application.id === selectedId);
  const requirements = selectedApplication ? loanDocuments[selectedApplication.loanType] : [];
  const documentsByType = useMemo(() => {
    const grouped = new Map<string, LoanDocument[]>();
    documents.forEach((document) => grouped.set(document.documentType, [...(grouped.get(document.documentType) ?? []), document]));
    return grouped;
  }, [documents]);

  const flagsByApplication = useMemo(() => {
    const flags = new Map<string, { count: number; severity: Severity }>();
    screeningFindings.forEach(({ document, screening: result }) => {
      if (!isPendingFlag(result)) return;
      const current = flags.get(document.applicationId) ?? { count: 0, severity: "NONE" as Severity };
      flags.set(document.applicationId, { count: current.count + 1, severity: maxSeverity(current.severity, result.severity) });
    });
    return flags;
  }, [screeningFindings]);
  const totalPendingFlags = screeningFindings.filter((finding) => isPendingFlag(finding.screening)).length;

  const queueCounts: Record<QueueFilter, number> = {
    ALL: applications.length,
    DOCUMENTS_PENDING: applications.filter((application) => application.status === "DOCUMENTS_PENDING").length,
    UNDER_REVIEW: applications.filter((application) => application.status === "UNDER_REVIEW").length,
    ACTION_REQUIRED: applications.filter((application) => application.actionRequired).length,
    FLAGGED: applications.filter((application) => flagsByApplication.has(application.id)).length,
  };
  const visibleApplications = applications.filter((application) => {
    const matchesText = `${application.applicantName} ${application.id} ${application.loanType}`.toLowerCase().includes(search.trim().toLowerCase());
    const matchesFilter = filter === "ALL"
      || (filter === "ACTION_REQUIRED" ? application.actionRequired
        : filter === "FLAGGED" ? flagsByApplication.has(application.id)
          : application.status === filter);
    return matchesText && matchesFilter;
  });

  const caseResults = useMemo(() => sortFlags(documents.flatMap((document) =>
    (documentScreenings[document.id] ?? []).filter(isCurrentScreening).map((result) => ({ document, screening: result })))), [documents, documentScreenings]);
  const pendingCaseFlags = caseResults.filter((item) => isPendingFlag(item.screening));
  const caseSeverity = pendingCaseFlags.reduce<Severity>((current, item) => maxSeverity(current, item.screening.severity), "NONE");
  const hasFinancialDocuments = documents.some((document) => FINANCIAL_TYPES.includes(document.documentType));
  const lastChecksRun = caseResults
    .filter((item) => item.screening.analysisMode === "LOCAL_RULES")
    .map((item) => item.screening.createdAt)
    .sort()
    .pop();
  const requiredDocuments = requirements.filter((requirement) => !requirement.optional);
  const receivedCount = requiredDocuments.filter((requirement) => (documentsByType.get(requirement.id) ?? []).length > 0).length;
  const approvedCount = requiredDocuments.filter((requirement) => {
    const files = documentsByType.get(requirement.id) ?? [];
    return files.length > 0 && files.every((document) => document.status === "APPROVED");
  }).length;

  const loadApplications = useCallback(async () => {
    const response = await fetch(`${API}/api/applications`);
    if (!response.ok) throw new Error("Unable to load the application queue.");
    const items: LoanApplication[] = await response.json();
    setApplications(items);
    setSelectedId((current) => current && items.some((item) => item.id === current) ? current : items[0]?.id ?? "");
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
    const entries = await Promise.all(nextDocuments.map(async (document) => {
      const [reviewsResponse, screeningsResponse] = await Promise.all([
        fetch(`${API}/api/documents/${document.id}/reviews`),
        fetch(`${API}/api/documents/${document.id}/screenings`),
      ]);
      if (!reviewsResponse.ok) throw new Error(`Unable to load review history for ${document.fileName}.`);
      if (!screeningsResponse.ok) throw new Error(`Unable to load screening history for ${document.fileName}.`);
      return [document.id, await reviewsResponse.json() as DocumentReview[], await screeningsResponse.json() as DocumentScreening[]] as const;
    }));
    setDocuments(nextDocuments);
    setUpdates(nextUpdates);
    setDocumentReviews(Object.fromEntries(entries.map(([id, reviews]) => [id, reviews])));
    setDocumentScreenings(Object.fromEntries(entries.map(([id, , screenings]) => [id, screenings])));
  }, []);

  const loadScreeningFindings = useCallback(async () => {
    const response = await fetch(`${API}/api/documents/screening-findings`);
    if (!response.ok) throw new Error("Unable to load financial document screening results.");
    setScreeningFindings(await response.json() as ScreeningFinding[]);
  }, []);

  useEffect(() => {
    const refresh = () => {
      loadApplications().catch(reportError("Unable to load applications."));
      loadScreeningFindings().catch(reportError("Unable to load screening results."));
    };
    refresh();
    fetch(`${API}/api/intelligence/document-screening/status`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Unable to check document screening status.");
        setScreening(await response.json());
      })
      .catch(reportError("Unable to check screening status."));
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [loadApplications, loadScreeningFindings, reportError]);

  useEffect(() => {
    if (!selectedId) {
      setDocuments([]);
      setUpdates([]);
      setDocumentReviews({});
      setDocumentScreenings({});
      return;
    }
    loadCase(selectedId).catch(reportError("Unable to load the application file."));
    const timer = window.setInterval(() => loadCase(selectedId).catch(reportError("Unable to refresh the application file.")), 10000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadCase, reportError]);

  // Reset the status form only when the saved values change, not on every background refresh.
  useEffect(() => {
    if (!selectedApplication) return;
    setStatusDraft(selectedApplication.status);
    setStatusMessage(selectedApplication.statusMessage ?? "");
    setActionRequired(selectedApplication.actionRequired ?? false);
  }, [selectedApplication?.id, selectedApplication?.status, selectedApplication?.statusMessage, selectedApplication?.actionRequired]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPreview(null);
      setShowCreateForm(false);
      setReplacingId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function run(key: string, fallback: string, action: () => Promise<string | void>) {
    setBusy(key);
    try {
      const success = await action();
      if (success) notify("success", success);
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : fallback);
    } finally {
      setBusy(null);
    }
  }

  function openApplication(id: string, tab?: CaseTab) {
    setSelectedId(id);
    setWorkspaceView("APPLICATIONS");
    setReplacingId(null);
    setPreview(null);
    if (tab) setCaseTab(tab);
  }

  function createApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run("create", "Unable to create the application.", async () => {
      const response = await fetch(`${API}/api/applications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
        }),
      });
      if (!response.ok) throw new Error(await problemMessage(response, "Unable to create the loan application."));
      const created: LoanApplication = await response.json();
      await loadApplications();
      openApplication(created.id, "DOCUMENTS");
      setShowCreateForm(false);
      setApplicantName("");
      setLoanPurpose("");
      return `Application opened for ${created.applicantName}.`;
    });
  }

  function uploadDocument(documentType: string, event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0 || !selectedApplication) return;
    const oversized = files.filter((file) => file.size > 10 * 1024 * 1024);
    if (oversized.length > 0) {
      notify("error", `Each document must be smaller than 10 MB. Too large: ${oversized.map((file) => file.name).join(", ")}.`);
      return;
    }
    const applicationId = selectedApplication.id;
    run(`upload:${documentType}`, "Upload failed.", async () => {
      let uploaded = 0;
      const failed: string[] = [];
      for (const file of files) {
        const formData = new FormData();
        formData.append("applicationId", applicationId);
        formData.append("documentType", documentType);
        formData.append("file", file);
        const response = await fetch(`${API}/api/documents`, { method: "POST", body: formData });
        if (response.ok) uploaded += 1;
        else failed.push(`${file.name}: ${await problemMessage(response, "Upload failed.")}`);
      }
      if (uploaded > 0) {
        await loadCase(applicationId);
        await loadApplications();
      }
      if (failed.length > 0) notify("error", `Some files were not uploaded. ${failed.join(" ")}`);
      return uploaded > 0 ? `${uploaded} ${uploaded === 1 ? "file" : "files"} uploaded to ${documentTypeLabels[documentType] ?? "the file"}.` : undefined;
    });
  }

  function reviewDocument(document: LoanDocument, status: "APPROVED" | "NEEDS_REUPLOAD") {
    const issue = reviewIssues[document.id]?.trim() ?? "";
    if (status === "NEEDS_REUPLOAD" && !issue) {
      notify("error", "Enter a reason so the applicant knows what to fix.");
      return;
    }
    run(`review:${document.id}:${status}`, "Unable to save the document review.", async () => {
      const response = await fetch(`${API}/api/documents/${document.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, issue: status === "APPROVED" ? null : issue, reviewMode: "MANUAL_PRIVATE" }),
      });
      if (!response.ok) throw new Error(await problemMessage(response, "Unable to save the document review."));
      setReplacingId(null);
      setReviewIssues((current) => ({ ...current, [document.id]: "" }));
      await loadCase(document.applicationId);
      await loadApplications();
      return status === "APPROVED" ? `${document.fileName} approved.` : `Replacement requested for ${document.fileName}.`;
    });
  }

  function screenDocument(document: LoanDocument) {
    run(`screen:${document.id}`, "AI second opinion failed.", async () => {
      const response = await fetch(`${API}/api/intelligence/documents/${document.id}/screen`, { method: "POST" });
      if (!response.ok) throw new Error(await problemMessage(response, "AI second opinion failed."));
      await loadCase(document.applicationId);
      await loadScreeningFindings();
      setCaseTab("FLAGS");
      return `AI second opinion added for ${document.fileName}.`;
    });
  }

  function runFinancialChecks(applicationId: string) {
    run("checks", "Financial checks failed.", async () => {
      const response = await fetch(`${API}/api/intelligence/applications/${applicationId}/financial-checks`, { method: "POST" });
      if (!response.ok) throw new Error(await problemMessage(response, "Financial checks failed."));
      const result = await response.json() as { documentsAnalyzed: number; documentsFlagged: number };
      await loadCase(applicationId);
      await loadScreeningFindings();
      setCaseTab("FLAGS");
      return `Checked ${result.documentsAnalyzed} document(s): ${result.documentsFlagged === 0 ? "nothing flagged" : `${result.documentsFlagged} flagged for review`}.`;
    });
  }

  function reviewScreeningFinding(finding: ScreeningFinding, status: "CONFIRMED" | "NOT_SUSPICIOUS") {
    run(`flag:${finding.screening.id}:${status}`, "Unable to save the flag review.", async () => {
      const response = await fetch(`${API}/api/documents/${finding.document.id}/screenings/${finding.screening.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, note: findingNotes[finding.screening.id]?.trim() || null }),
      });
      if (!response.ok) throw new Error(await problemMessage(response, "Unable to save the flag review."));
      await loadScreeningFindings();
      if (finding.document.applicationId === selectedId) await loadCase(selectedId);
      return status === "CONFIRMED" ? "Concern confirmed for follow-up." : "Flag marked not suspicious.";
    });
  }

  function saveApplicationUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedApplication) return;
    const applicationId = selectedApplication.id;
    run("status", "Unable to update the application.", async () => {
      const params = new URLSearchParams({ status: statusDraft, actionRequired: String(actionRequired) });
      if (statusMessage.trim()) params.set("message", statusMessage.trim());
      const response = await fetch(`${API}/api/applications/${applicationId}/status?${params}`, { method: "PUT" });
      if (!response.ok) throw new Error(await problemMessage(response, "Unable to update the application status."));
      await loadApplications();
      await loadCase(applicationId);
      return "Application status saved.";
    });
  }

  const flagCardProps = (finding: ScreeningFinding) => ({
    finding,
    note: findingNotes[finding.screening.id] ?? "",
    busy,
    onNote: (note: string) => setFindingNotes((current) => ({ ...current, [finding.screening.id]: note })),
    onReview: (status: "CONFIRMED" | "NOT_SUSPICIOUS") => reviewScreeningFinding(finding, status),
    onPreview: (page?: number) => setPreview({ document: finding.document, page }),
  });

  const reviewQueue = sortFlags(screeningFindings.filter(({ screening: result }) => {
    if (reviewFilter === "ALL") return true;
    if (reviewFilter === "CLEAN") return !result.suspicious;
    if (reviewFilter === "PENDING") return isPendingFlag(result);
    return result.employeeReviewStatus === reviewFilter;
  }));
  const reviewCounts: Record<ReviewFilter, number> = {
    PENDING: totalPendingFlags,
    CONFIRMED: screeningFindings.filter((item) => item.screening.employeeReviewStatus === "CONFIRMED").length,
    NOT_SUSPICIOUS: screeningFindings.filter((item) => item.screening.employeeReviewStatus === "NOT_SUSPICIOUS").length,
    CLEAN: screeningFindings.filter((item) => !item.screening.suspicious).length,
    ALL: screeningFindings.length,
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">DL</span><div><strong>Digital Lending</strong><small>Loan operations</small></div></div>
        <nav className="top-nav" aria-label="Workspace">
          <button className={workspaceView === "APPLICATIONS" ? "active" : ""} onClick={() => setWorkspaceView("APPLICATIONS")}>Applications</button>
          <button className={workspaceView === "FINDINGS" ? "active" : ""} onClick={() => { setWorkspaceView("FINDINGS"); setPreview(null); }}>
            Flag review{totalPendingFlags > 0 && <span className="count-badge">{totalPendingFlags}</span>}
          </button>
        </nav>
        <div className="topbar-actions">
          <span className="user-chip" title="Authentication is not enabled in this development build">Bank employee</span>
          <button className="btn btn-primary" onClick={() => setShowCreateForm(true)} aria-label="New application">+ New<span className="hide-sm">&nbsp;application</span></button>
        </div>
      </header>

      <div className={`layout ${preview ? "layout-preview" : ""}`}>
        <main className="layout-main">
          {workspaceView === "FINDINGS" ? (
            <section className="review-page">
              <div className="page-head">
                <div><h1>Flag review</h1><p>Flags from local financial checks and AI second opinions across every application. Suggestions only — you make each decision.</p></div>
              </div>
              <div className="chips" role="tablist" aria-label="Filter flags">
                {([["PENDING", "Awaiting review"], ["CONFIRMED", "Confirmed"], ["NOT_SUSPICIOUS", "Not suspicious"], ["CLEAN", "No issues"], ["ALL", "All"]] as [ReviewFilter, string][]).map(([id, label]) => (
                  <button key={id} role="tab" aria-selected={reviewFilter === id} className={`chip ${reviewFilter === id ? "chip-active" : ""}`} onClick={() => setReviewFilter(id)}>{label}<span>{reviewCounts[id]}</span></button>
                ))}
              </div>
              {reviewQueue.length === 0 ? (
                <EmptyState title={reviewFilter === "PENDING" ? "Nothing waiting for review" : "No flags in this view"} text="Run financial checks from an application's Flags tab. New flags appear here." />
              ) : (
                <div className="flag-list">
                  {reviewQueue.map((finding) => {
                    const application = applications.find((item) => item.id === finding.document.applicationId);
                    return <FlagCard key={finding.screening.id} {...flagCardProps(finding)} application={application} onOpenApplication={() => openApplication(finding.document.applicationId, "FLAGS")} />;
                  })}
                </div>
              )}
            </section>
          ) : (
            <div className="workspace">
              <aside className="queue" aria-label="Application queue">
                <div className="queue-head">
                  <h2>Applications</h2>
                  <button className="icon-btn" title="Refresh" aria-label="Refresh applications" onClick={() => loadApplications().catch(reportError("Unable to refresh the queue."))}>↻</button>
                </div>
                <input className="search" type="search" aria-label="Search applications" placeholder="Search name or reference" value={search} onChange={(event) => setSearch(event.target.value)} />
                <div className="chips chips-wrap">
                  {([["ALL", "All"], ["FLAGGED", "Flagged"], ["DOCUMENTS_PENDING", "Needs documents"], ["UNDER_REVIEW", "Under review"], ["ACTION_REQUIRED", "Action required"]] as [QueueFilter, string][]).map(([id, label]) => (
                    <button key={id} className={`chip chip-sm ${filter === id ? "chip-active" : ""}`} onClick={() => setFilter(id)}>{label}<span>{queueCounts[id]}</span></button>
                  ))}
                </div>
                <div className="queue-list">
                  {visibleApplications.map((application) => {
                    const flags = flagsByApplication.get(application.id);
                    return (
                      <button className={`queue-item ${selectedId === application.id ? "queue-item-active" : ""}`} key={application.id} onClick={() => openApplication(application.id)}>
                        <span className={`avatar avatar-${application.loanType.toLowerCase()}`}>{application.applicantName.slice(0, 1).toUpperCase()}</span>
                        <span className="queue-info">
                          <span className="queue-line"><strong>{application.applicantName}</strong><span className="queue-amount">{formatInr(application.requestedAmount)}</span></span>
                          <small>{loanTypeLabels[application.loanType]} · {reference(application.id)}</small>
                          <span className="queue-line queue-badges">
                            <StatusBadge application={application} />
                            {flags && <span className={`badge sev-${flags.severity.toLowerCase()}`}>{flags.count} to review</span>}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  {visibleApplications.length === 0 && <p className="muted queue-empty">No applications match.</p>}
                </div>
              </aside>

              <section className="case">
                {selectedApplication ? (
                  <>
                    <section className="card case-header">
                      <div className="case-identity">
                        <span className={`avatar avatar-lg avatar-${selectedApplication.loanType.toLowerCase()}`}>{selectedApplication.applicantName.slice(0, 1).toUpperCase()}</span>
                        <div className="case-title">
                          <p className="case-meta">{loanTypeLabels[selectedApplication.loanType]} · Ref {reference(selectedApplication.id)} · Opened {new Date(selectedApplication.createdAt).toLocaleDateString("en-IN")}</p>
                          <h1>{selectedApplication.applicantName}</h1>
                          <p className="case-facts"><b>{formatInr(selectedApplication.requestedAmount)}</b> over {selectedApplication.tenureMonths} months{selectedApplication.monthlyIncome ? <> · income {formatInr(selectedApplication.monthlyIncome)}/month</> : null}</p>
                        </div>
                        <StatusBadge application={selectedApplication} large />
                      </div>
                      <div className="case-progress">
                        <ProgressStat label="Required documents received" value={receivedCount} total={requiredDocuments.length} />
                        <ProgressStat label="Required documents approved" value={approvedCount} total={requiredDocuments.length} />
                        <button className={`flag-summary sev-${caseSeverity.toLowerCase()}`} onClick={() => setCaseTab("FLAGS")}>
                          <strong>{pendingCaseFlags.length}</strong>
                          <span>{pendingCaseFlags.length === 1 ? "flag" : "flags"} awaiting review</span>
                        </button>
                      </div>
                      <nav className="case-tabs" role="tablist" aria-label="Application sections">
                        <button role="tab" aria-selected={caseTab === "DOCUMENTS"} className={caseTab === "DOCUMENTS" ? "active" : ""} onClick={() => setCaseTab("DOCUMENTS")}>Documents <span>{documents.length}</span></button>
                        <button role="tab" aria-selected={caseTab === "FLAGS"} className={caseTab === "FLAGS" ? "active" : ""} onClick={() => setCaseTab("FLAGS")}>Financial flags {pendingCaseFlags.length > 0 && <span className={`tab-alert sev-${caseSeverity.toLowerCase()}`}>{pendingCaseFlags.length}</span>}</button>
                        <button role="tab" aria-selected={caseTab === "DETAILS"} className={caseTab === "DETAILS" ? "active" : ""} onClick={() => setCaseTab("DETAILS")}>Details &amp; activity</button>
                      </nav>
                    </section>

                    {caseTab === "DOCUMENTS" && (
                      <section className="card">
                        <div className="card-head">
                          <div><h2>Document checklist</h2><p className="muted">{loanTypeLabels[selectedApplication.loanType]} · PDF, JPG or PNG up to 10 MB. Click a file name to preview it.</p></div>
                        </div>
                        <ul className="checklist">
                          {requirements.map((requirement) => {
                            const files = documentsByType.get(requirement.id) ?? [];
                            const allowsMultiple = FINANCIAL_TYPES.includes(requirement.id);
                            const state = files.length === 0 ? "missing"
                              : files.some((file) => file.status === "NEEDS_REUPLOAD" || file.status === "REJECTED") ? "issue"
                                : files.every((file) => file.status === "APPROVED") ? "approved" : "received";
                            const uploading = busy === `upload:${requirement.id}`;
                            return (
                              <li className={`requirement req-${state}`} key={requirement.id}>
                                <div className="req-row">
                                  <span className="req-icon" aria-hidden="true">{state === "approved" ? "✓" : state === "issue" ? "!" : state === "received" ? "•" : ""}</span>
                                  <div className="req-text">
                                    <strong>{requirement.title}{requirement.optional && <span className="tag">Optional</span>}</strong>
                                    <small>{files.length === 0 ? requirement.description : `${files.length} ${files.length === 1 ? "file" : "files"} · ${state === "approved" ? "all approved" : state === "issue" ? "needs attention" : "awaiting review"}`}</small>
                                  </div>
                                  <label className={`btn btn-sm ${files.length === 0 ? "btn-primary-soft" : "btn-secondary"} ${anyBusy ? "btn-disabled" : ""}`}>
                                    {uploading ? "Uploading…" : files.length === 0 ? "Upload" : allowsMultiple ? "Add files" : "Upload new"}
                                    <input className="visually-hidden" type="file" accept=".pdf,.png,.jpg,.jpeg" multiple={allowsMultiple} disabled={anyBusy} onChange={(event) => uploadDocument(requirement.id, event)} aria-label={`Upload ${requirement.title}`} />
                                  </label>
                                </div>
                                {files.length > 0 && (
                                  <ul className="file-list">
                                    {files.map((document) => {
                                      const results = (documentScreenings[document.id] ?? []).filter(isCurrentScreening);
                                      const pending = results.filter(isPendingFlag);
                                      const severity = pending.reduce<Severity>((current, result) => maxSeverity(current, result.severity), "NONE");
                                      const lastReview = documentReviews[document.id]?.[0];
                                      const financial = FINANCIAL_TYPES.includes(document.documentType);
                                      return (
                                        <li className="file-row" key={document.id}>
                                          <div className="file-top">
                                            <button className="file-name" onClick={() => setPreview({ document })} title="Preview">
                                              <span className="file-ext">{document.fileName.split(".").pop()?.toUpperCase()}</span>{document.fileName}
                                            </button>
                                            <span className={`badge doc-${document.status.toLowerCase()}`}>{documentStatusLabels[document.status] ?? document.status}</span>
                                            {pending.length > 0 && <button className={`badge badge-button sev-${severity.toLowerCase()}`} onClick={() => setCaseTab("FLAGS")}>{pending.length} {pending.length === 1 ? "flag" : "flags"}</button>}
                                            {financial && results.length > 0 && pending.length === 0 && results.every((result) => !result.suspicious) && <span className="badge badge-ok">Checks clear</span>}
                                          </div>
                                          <div className="file-sub">
                                            <span className="muted">{formatSize(document.size)} · uploaded {formatDateTime(document.uploadedAt)}{lastReview ? ` · last review: ${(documentStatusLabels[lastReview.status] ?? lastReview.status).toLowerCase()} ${formatDateTime(lastReview.createdAt)}` : ""}</span>
                                            <div className="file-actions">
                                              {financial && screening?.configured && (
                                                <button className="btn btn-ghost btn-sm" disabled={anyBusy} onClick={() => screenDocument(document)} title={`Send a locally redacted copy to ${screening.provider} for a second opinion (files up to 3 pages)`}>
                                                  {busy === `screen:${document.id}` ? "Analyzing…" : "AI second opinion"}
                                                </button>
                                              )}
                                              <a className="btn btn-ghost btn-sm" href={`${API}/api/documents/${document.id}/content`}>Download</a>
                                              <button className="btn btn-sm btn-warn" disabled={anyBusy} onClick={() => setReplacingId(replacingId === document.id ? null : document.id)}>Request replacement</button>
                                              <button className="btn btn-sm btn-approve" disabled={anyBusy || document.status === "APPROVED"} onClick={() => reviewDocument(document, "APPROVED")}>
                                                {busy === `review:${document.id}:APPROVED` ? "Approving…" : document.status === "APPROVED" ? "Approved" : "Approve"}
                                              </button>
                                            </div>
                                          </div>
                                          {document.issue && document.status !== "APPROVED" && <p className="file-issue">Replacement requested: {document.issue}</p>}
                                          {replacingId === document.id && (
                                            <form className="inline-form" onSubmit={(event) => { event.preventDefault(); reviewDocument(document, "NEEDS_REUPLOAD"); }}>
                                              <input autoFocus aria-label={`Reason for replacing ${document.fileName}`} placeholder="What should the applicant fix? e.g. page 2 is cut off" value={reviewIssues[document.id] ?? ""} onChange={(event) => setReviewIssues((current) => ({ ...current, [document.id]: event.target.value }))} />
                                              <button className="btn btn-sm btn-warn-solid" disabled={anyBusy}>{busy === `review:${document.id}:NEEDS_REUPLOAD` ? "Sending…" : "Send request"}</button>
                                              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setReplacingId(null)}>Cancel</button>
                                            </form>
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    )}

                    {caseTab === "FLAGS" && (
                      <section className="card">
                        <div className="card-head">
                          <div>
                            <h2>Financial flags</h2>
                            <p className="muted">Local checks read every bank statement and salary slip in this application on bank servers. {lastChecksRun ? `Last run ${formatDateTime(lastChecksRun)}.` : "Not run yet."}</p>
                          </div>
                          <button className="btn btn-primary" disabled={!hasFinancialDocuments || anyBusy} onClick={() => runFinancialChecks(selectedApplication.id)} title={hasFinancialDocuments ? undefined : "Upload bank statements or salary slips first"}>
                            {busy === "checks" ? "Running checks…" : lastChecksRun ? "Re-run financial checks" : "Run financial checks"}
                          </button>
                        </div>
                        {!hasFinancialDocuments ? (
                          <EmptyState title="No financial documents yet" text="Upload bank statements or salary slips on the Documents tab, then run the checks here." />
                        ) : caseResults.length === 0 ? (
                          <EmptyState title="Checks have not been run" text="Run financial checks to compare balances, payslip totals, salary credits, and statement periods." />
                        ) : (
                          <div className="flag-list">{caseResults.map((finding) => <FlagCard key={finding.screening.id} {...flagCardProps(finding)} />)}</div>
                        )}
                        <details className="note-box">
                          <summary>How flags work{screening?.configured ? ` · AI second opinion uses ${screening.provider} ${screening.model}` : ""}</summary>
                          <p>Local checks never send documents anywhere and store the exact rows involved so you can verify them. Values read with OCR from scanned pages are marked for verification.</p>
                          <p>{screening?.message ?? "Checking hosted screening status."} AI second opinions store only flag codes and page numbers, never values. Flags are suggestions; confirm or dismiss each one.</p>
                        </details>
                      </section>
                    )}

                    {caseTab === "DETAILS" && (
                      <div className="details-grid">
                        <div className="stack">
                          <section className="card">
                            <div className="card-head"><h2>Loan details</h2></div>
                            <dl className="detail-list">
                              <Detail label="Product" value={loanTypeLabels[selectedApplication.loanType]} />
                              <Detail label="Requested amount" value={formatInr(selectedApplication.requestedAmount)} />
                              <Detail label="Tenure" value={`${selectedApplication.tenureMonths} months`} />
                              <Detail label="Purpose" value={selectedApplication.loanPurpose || "Not provided"} />
                              <Detail label="Monthly income" value={selectedApplication.monthlyIncome ? formatInr(selectedApplication.monthlyIncome) : "Not provided"} />
                              {selectedApplication.employmentType && <Detail label="Employment" value={selectedApplication.employmentType === "SELF_EMPLOYED" ? "Self-employed" : "Salaried"} />}
                              {selectedApplication.businessName && <Detail label="Business" value={selectedApplication.businessName} />}
                              {selectedApplication.gstNumber && <Detail label="GST number" value={selectedApplication.gstNumber} />}
                              {selectedApplication.propertyAddress && <Detail label="Property address" value={selectedApplication.propertyAddress} />}
                              {selectedApplication.propertyValue ? <Detail label="Property value" value={formatInr(selectedApplication.propertyValue)} /> : null}
                            </dl>
                          </section>
                          <form className="card status-form" onSubmit={saveApplicationUpdate}>
                            <div className="card-head">
                              <h2>Update status</h2>
                              <span className={`badge ${selectedApplication.manualStatusOverride ? "badge-warn" : "badge-neutral"}`}>{selectedApplication.manualStatusOverride ? "Manual correction active" : "Automatic tracking"}</span>
                            </div>
                            <p className="muted">{selectedApplication.manualStatusOverride ? "Your correction stays until a required document changes." : "Uploads and document reviews update the status automatically. Correct it here if needed."}</p>
                            <label className="field">Status<select value={statusDraft} onChange={(event) => setStatusDraft(event.target.value as LoanStatus)}>{Object.entries(statusLabels).map(([status, label]) => <option key={status} value={status}>{label}</option>)}</select></label>
                            <label className="field">Note for the case file<textarea value={statusMessage} onChange={(event) => setStatusMessage(event.target.value)} placeholder="Why the status changed" rows={3} /></label>
                            <label className="check-field"><input type="checkbox" checked={actionRequired} onChange={(event) => setActionRequired(event.target.checked)} /><span><strong>Action required</strong><small>Highlights this application in the queue.</small></span></label>
                            <button className="btn btn-primary" disabled={anyBusy}>{busy === "status" ? "Saving…" : "Save status"}</button>
                          </form>
                        </div>
                        <section className="card">
                          <div className="card-head"><h2>Activity</h2><span className="muted small">Refreshes every 10 s</span></div>
                          {updates.length === 0 ? <p className="muted">No activity recorded yet.</p> : (
                            <ol className="timeline">
                              {updates.map((update) => (
                                <li key={update.id} className={update.actionRequired ? "timeline-issue" : ""}>
                                  <strong>{update.source === "AUTOMATIC" ? "Automatic · " : update.source === "SYSTEM" ? "System · " : update.source === "MANUAL" ? "Employee · " : ""}{update.actionRequired ? "Action required" : statusLabels[update.status]}</strong>
                                  {update.message && <p>{update.message}</p>}
                                  <time>{formatDateTime(update.createdAt)}</time>
                                </li>
                              ))}
                            </ol>
                          )}
                        </section>
                      </div>
                    )}
                  </>
                ) : (
                  <EmptyState title="Select an application" text="Choose an applicant from the queue, or open a new application." action={<button className="btn btn-primary" onClick={() => setShowCreateForm(true)}>+ New application</button>} />
                )}
              </section>
            </div>
          )}
          <footer className="footer">Internal employee workspace · Development build — authentication not enabled</footer>
        </main>
        {preview && <DocumentPreview preview={preview} onClose={() => setPreview(null)} />}
      </div>

      {showCreateForm && (
        <div className="modal-backdrop" onMouseDown={() => setShowCreateForm(false)}>
          <form className="modal" role="dialog" aria-modal="true" aria-labelledby="create-title" onMouseDown={(event) => event.stopPropagation()} onSubmit={createApplication}>
            <div className="card-head"><div><h2 id="create-title">New loan application</h2><p className="muted">Opened on behalf of an applicant at your branch. Starts in Documents pending.</p></div><button type="button" className="icon-btn" aria-label="Close" onClick={() => setShowCreateForm(false)}>×</button></div>
            <div className="form-grid">
              <label className="field">Applicant name<input autoFocus value={applicantName} onChange={(event) => setApplicantName(event.target.value)} required /></label>
              <label className="field">Loan product<select value={loanType} onChange={(event) => setLoanType(event.target.value as LoanType)}><option value="PERSONAL">Personal loan</option><option value="HOME">Home loan</option><option value="BUSINESS">Business loan</option></select></label>
              <label className="field">Requested amount (₹)<input type="number" min="1000" value={requestedAmount} onChange={(event) => setRequestedAmount(event.target.value)} required /></label>
              <label className="field">Tenure<select value={tenureMonths} onChange={(event) => setTenureMonths(event.target.value)}>{[12, 24, 36, 48, 60, 84, 120, 180, 240, 300].map((month) => <option value={month} key={month}>{month} months</option>)}</select></label>
              <label className="field field-wide">Loan purpose<input value={loanPurpose} onChange={(event) => setLoanPurpose(event.target.value)} required /></label>
              {loanType === "PERSONAL" && <><label className="field">Monthly income (₹)<input type="number" min="0" value={monthlyIncome} onChange={(event) => setMonthlyIncome(event.target.value)} /></label><label className="field">Employment type<select value={employmentType} onChange={(event) => setEmploymentType(event.target.value)}><option value="SALARIED">Salaried</option><option value="SELF_EMPLOYED">Self-employed</option></select></label></>}
              {loanType === "HOME" && <><label className="field">Property address<input value={propertyAddress} onChange={(event) => setPropertyAddress(event.target.value)} /></label><label className="field">Property value (₹)<input type="number" min="0" value={propertyValue} onChange={(event) => setPropertyValue(event.target.value)} /></label></>}
              {loanType === "BUSINESS" && <><label className="field">Business name<input value={businessName} onChange={(event) => setBusinessName(event.target.value)} /></label><label className="field">GST number (optional)<input value={gstNumber} onChange={(event) => setGstNumber(event.target.value)} /></label></>}
            </div>
            <div className="modal-actions"><button type="button" className="btn btn-secondary" onClick={() => setShowCreateForm(false)}>Cancel</button><button className="btn btn-primary" disabled={anyBusy}>{busy === "create" ? "Creating…" : "Create application"}</button></div>
          </form>
        </div>
      )}

      <div className="toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
            <span>{toast.text}</span>
            <button aria-label="Dismiss" onClick={() => dismissToast(toast.id)}>×</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function StatusBadge({ application, large }: { application: LoanApplication; large?: boolean }) {
  const key = application.actionRequired ? "action" : application.status.toLowerCase();
  return <span className={`badge status-${key} ${large ? "badge-lg" : ""}`}>{application.actionRequired ? "Action required" : statusLabels[application.status]}</span>;
}

function ProgressStat({ label, value, total }: { label: string; value: number; total: number }) {
  const percent = total === 0 ? 100 : Math.round((value / total) * 100);
  return (
    <div className="progress-stat">
      <div className="progress-label"><span>{label}</span><strong>{value}/{total}</strong></div>
      <div className="progress-track" role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={total}><span style={{ width: `${percent}%` }} /></div>
    </div>
  );
}

function FlagCard({
  finding,
  application,
  note,
  busy,
  onNote,
  onReview,
  onPreview,
  onOpenApplication,
}: {
  finding: ScreeningFinding;
  application?: LoanApplication;
  note: string;
  busy: string | null;
  onNote: (note: string) => void;
  onReview: (status: "CONFIRMED" | "NOT_SUSPICIOUS") => void;
  onPreview: (page?: number) => void;
  onOpenApplication?: () => void;
}) {
  const { document, screening: result } = finding;
  const pending = isPendingFlag(result);
  const severity = result.severity.toLowerCase();
  const local = result.analysisMode === "LOCAL_RULES";
  const flaggedCodes = result.findingCodes.filter((code) => code !== "NO_SUSPICIOUS_INDICATORS");

  if (!result.suspicious) {
    return (
      <article className="flag-card flag-clean">
        <div className="flag-head">
          <div className="flag-title">
            <span className="flag-source">{local ? "Local checks" : `AI second opinion · ${result.provider}`} · {documentTypeLabels[document.documentType] ?? document.documentType}{application && <> · <button className="link" onClick={onOpenApplication}>{application.applicantName}</button></>}</span>
            <button className="link link-strong" onClick={() => onPreview()}>{document.fileName}</button>
          </div>
          <span className="badge badge-ok">No issues found</span>
        </div>
        <p className="flag-meta">{formatDateTime(result.createdAt)} · {result.pagesAnalyzed} of {result.totalPages} pages · legibility {result.legibility.toLowerCase()}</p>
      </article>
    );
  }

  return (
    <article className={`flag-card flag-${severity}`}>
      <div className="flag-head">
        <div className="flag-title">
          <span className="flag-source">{local ? "Local checks" : `AI second opinion · ${result.provider}`} · {documentTypeLabels[document.documentType] ?? document.documentType}{application && <> · <button className="link" onClick={onOpenApplication}>{application.applicantName} ({reference(application.id)})</button></>}</span>
          <button className="link link-strong" onClick={() => onPreview()}>{document.fileName}</button>
        </div>
        <div className="flag-badges">
          <span className={`badge sev-${severity}`}>{result.severity.charAt(0) + result.severity.slice(1).toLowerCase()} priority</span>
          <span className={`badge review-${result.employeeReviewStatus.toLowerCase()}`}>{reviewStatusLabels[result.employeeReviewStatus]}</span>
        </div>
      </div>

      {result.evidenceDetails?.length ? (
        <ul className="evidence">
          {result.evidenceDetails.map((detail, index) => (
            <li key={index} className={`sev-line-${detail.severity.toLowerCase()}`}>
              <div className="evidence-title">
                <strong>{findingLabel(detail.code)}</strong>
                {detail.pages.map((page) => <button key={page} className="page-chip" onClick={() => onPreview(page)} title={`Open page ${page}`}>p. {page}</button>)}
              </div>
              <p>{detail.message}</p>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="evidence">
          <li className={`sev-line-${severity}`}>
            <div className="evidence-title">
              <strong>{flaggedCodes.map(findingLabel).join(", ")}</strong>
              {result.evidencePages.map((page) => <button key={page} className="page-chip" onClick={() => onPreview(page)} title={`Open page ${page}`}>p. {page}</button>)}
            </div>
            <p className="muted">The hosted model returns codes and pages only. Check the highlighted pages in the original document.</p>
          </li>
        </ul>
      )}

      <p className="flag-meta">{result.modelId} · {formatDateTime(result.createdAt)} · {result.pagesAnalyzed} of {result.totalPages} pages · legibility {result.legibility.toLowerCase()}</p>

      {pending ? (
        <div className="flag-actions">
          <input aria-label={`Review note for ${document.fileName}`} placeholder="Note (optional), e.g. confirmed with applicant" value={note} onChange={(event) => onNote(event.target.value)} />
          <button className="btn btn-sm btn-secondary" disabled={busy !== null} onClick={() => onReview("NOT_SUSPICIOUS")}>{busy === `flag:${result.id}:NOT_SUSPICIOUS` ? "Saving…" : "Not suspicious"}</button>
          <button className="btn btn-sm btn-danger" disabled={busy !== null} onClick={() => onReview("CONFIRMED")}>{busy === `flag:${result.id}:CONFIRMED` ? "Saving…" : "Confirm concern"}</button>
        </div>
      ) : result.employeeReviewNote ? (
        <p className="flag-note">Reviewer note: {result.employeeReviewNote}</p>
      ) : null}
    </article>
  );
}

function DocumentPreview({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  const { document, page } = preview;
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [loadError, setLoadError] = useState("");
  const [zoom, setZoom] = useState(100);
  const pageRefs = React.useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    let cancelled = false;
    setPageCount(null);
    setLoadError("");
    fetch(`${API}/api/intelligence/documents/${document.id}/preview`)
      .then(async (response) => {
        if (!response.ok) throw new Error(await problemMessage(response, "The preview could not be loaded."));
        const body = await response.json() as { pages: number };
        if (!cancelled) setPageCount(body.pages);
      })
      .catch((cause: unknown) => { if (!cancelled) setLoadError(cause instanceof Error ? cause.message : "The preview could not be loaded."); });
    return () => { cancelled = true; };
  }, [document.id]);

  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  // Scroll only the preview pane; scrollIntoView would also move the page behind it.
  useEffect(() => {
    const target = page ? pageRefs.current[page] : null;
    if (pageCount && target && bodyRef.current) bodyRef.current.scrollTo({ top: target.offsetTop - 16 });
  }, [pageCount, page]);

  return (
    <aside className="preview" aria-label={`Preview of ${document.fileName}`}>
      <div className="preview-head">
        <div className="preview-title"><strong title={document.fileName}>{document.fileName}</strong><small>{documentTypeLabels[document.documentType] ?? document.documentType}{pageCount ? ` · ${pageCount} ${pageCount === 1 ? "page" : "pages"}` : ""}{page ? ` · showing page ${page}` : ""}</small></div>
        <div className="zoom-controls" role="group" aria-label="Zoom">
          <button className="icon-btn" aria-label="Zoom out" disabled={zoom <= 60} onClick={() => setZoom((value) => Math.max(60, value - 20))}>−</button>
          <button className="zoom-value" onClick={() => setZoom(100)} title="Fit to width">{zoom === 100 ? "Fit" : `${zoom}%`}</button>
          <button className="icon-btn" aria-label="Zoom in" disabled={zoom >= 240} onClick={() => setZoom((value) => Math.min(240, value + 20))}>+</button>
        </div>
        <a className="btn btn-sm btn-secondary" href={`${API}/api/documents/${document.id}/content`}>Download</a>
        <button className="icon-btn" aria-label="Close preview" onClick={onClose}>×</button>
      </div>
      <div className="preview-body" ref={bodyRef}>
        {loadError ? <p className="preview-message">{loadError} Use Download to open the original.</p>
          : pageCount === null ? <p className="preview-message">Loading preview…</p>
            : Array.from({ length: pageCount }, (_, index) => index + 1).map((number) => (
              <div key={number} ref={(element) => { pageRefs.current[number] = element; }} className={`preview-page ${number === page ? "preview-page-target" : ""}`} style={{ width: `${zoom}%` }}>
                <span className="preview-page-label">Page {number}</span>
                <img src={`${API}/api/intelligence/documents/${document.id}/preview/${number}`} alt={`${document.fileName}, page ${number}`} loading={number === page || number === 1 ? "eager" : "lazy"} />
              </div>
            ))}
      </div>
    </aside>
  );
}

function EmptyState({ title, text, action }: { title: string; text: string; action?: React.ReactNode }) {
  return <div className="empty"><strong>{title}</strong><p>{text}</p>{action}</div>;
}

function Detail({ label, value }: { label: string; value: string }) {
  return <div className="detail"><dt>{label}</dt><dd>{value}</dd></div>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
