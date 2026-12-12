"use client";
import { reportCooldown } from '@/lib/useRateCooldown';
import { getWorkspaceMode } from '@/lib/workspaceMode';
import { readApiResponse } from '@/lib/apiResponse.mjs';
import { normalizeReferenceCategory } from '@/lib/referenceCategories.mjs';
import { UNIVERSAL_AVAILABLE, UNIVERSAL_UNAVAILABLE_MESSAGE, isUniversalTraceType } from '@/lib/universalAvailability.mjs';
import { artworkExportName } from '@/lib/artworkExport.mjs';
import { VECTORIZER_WORKSPACE } from '@/lib/recraftVectorizer.mjs';

// ─── React & Routing ──────────────────────────────────────────────────────────
import BackToWorkspace from "@/components/BackToWorkspace";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams, useRouter } from "next/navigation";

// ─── Data & Auth ──────────────────────────────────────────────────────────────
import { createClient } from "@/utils/supabase/client";

// ─── Icons ────────────────────────────────────────────────────────────────────
import { Eye, Pencil, CheckCircle2, Share2 } from "lucide-react";

// ─── Hooks ────────────────────────────────────────────────────────────────────
import { useTraceExecution } from "./hooks/useTraceExecution";

// ─── Components ───────────────────────────────────────────────────────────────
import SplitViewCanvas from "./components/SplitViewCanvas";
import PropertiesPanel from "./components/PropertiesPanel";
import UpscalePropertiesPanel from "./components/UpscalePropertiesPanel";
import WorkspacePropertiesSidebar from "./components/WorkspacePropertiesSidebar";
import CropModal from "./components/CropModal";
import EraseModal from "./components/EraseModal";
import ArtworkEditModal from "./components/ArtworkEditModal";
import RemoveBgModal from "./components/RemoveBgModal";
import CompareModal from "./components/CompareModal";
import NoCreditsModal from "./components/NoCreditsModal";
import TopUpModal from "@/components/TopUpModal";
import AccountCreditMenu from "@/components/AccountCreditMenu";
import ShortcutsModal from "./components/ShortcutsModal";
import ShareProjectModal from "./components/ShareProjectModal";

// ─── Constants ────────────────────────────────────────────────────────────────
import { CREDIT_COST } from "@/lib/pricing";
import { DEFAULT_EXTRACTION_RESOLUTION } from "@/lib/extractionResolution.mjs";
import { evaluateExtendIntent } from "@/lib/aspectRatio";
import {
  trackExport,
  trackGenerationFailure,
  trackGenerationStart,
  trackGenerationSuccess,
} from "@/lib/analytics.mjs";

// ─── Supabase client — created ONCE at module level, not inside the component ─
const supabase = createClient();

export default function Workspace() {
  const router = useRouter();
  const params = useParams();
  const projectId = params.id;

  // ─── Core State ───────────────────────────────────────────────────────────
  const [project, setProject] = useState(null);
  const [projectLoadError, setProjectLoadError] = useState('');
  const [projectLoadAttempt, setProjectLoadAttempt] = useState(0);
  const [user, setUser] = useState(null);
  const [userCredits, setUserCredits] = useState(null);
  // Lifted out of PropertiesPanel: Extend Design re-runs the vectorize stage from
  // here, so it needs the colour setting too.
  const [vectorColors, setVectorColors] = useState("auto");
  const [extractionResolution, setExtractionResolution] = useState(DEFAULT_EXTRACTION_RESOLUTION);
  const [garmentProvider, setGarmentProvider] = useState('nano-banana');
  useEffect(() => { setGarmentProvider('nano-banana'); }, [projectId]);
  useEffect(() => { setExtractionResolution(DEFAULT_EXTRACTION_RESOLUTION); }, [projectId]);
  const [isSavingReferenceCategory, setIsSavingReferenceCategory] = useState(false);

  // ─── Modal State ──────────────────────────────────────────────────────────
  const [showCropModal, setShowCropModal] = useState(false);
  const [skippedCrop, setSkippedCrop] = useState(null);
  const [showEraseModal, setShowEraseModal] = useState(false);
  const [showAiEdit, setShowAiEdit] = useState(false);
  const appliedEditRef = useRef(null);
  const [showRemoveBgModal, setShowRemoveBgModal] = useState(false);

  // ─── Extend Design (in-canvas) State ──────────────────────────────────────
  const [extendMode, setExtendMode] = useState(false);
  const [extendPads, setExtendPads] = useState({ top: 0, right: 0, bottom: 0, left: 0 });
  const [extendSource, setExtendSource] = useState(null); // { width, height } of the flat extract
  const [extendProcessing, setExtendProcessing] = useState(false);
  const [showCompare, setShowCompare] = useState(false);
  const [showNoCreditsModal, setShowNoCreditsModal] = useState(false);
  const [showTopUpModal, setShowTopUpModal] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [isSavingCrop, setIsSavingCrop] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitleValue, setEditTitleValue] = useState("");
  const [upscaleStatus, setUpscaleStatus] = useState("idle");
  const [upscaleError, setUpscaleError] = useState("");
  const [projectAccess, setProjectAccess] = useState(null);
  const [projectExpiresAt, setProjectExpiresAt] = useState(null);
  const [separateArtCreditCost, setSeparateArtCreditCost] = useState(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const canEditProject = projectAccess === "owner" || projectAccess === "edit";
  const universalUnavailable = !UNIVERSAL_AVAILABLE && isUniversalTraceType(project?.trace_type);
  const canModifyProject = canEditProject && !universalUnavailable;
  const isProjectOwner = projectAccess === "owner";

  // ─── Hooks ────────────────────────────────────────────────────────────────
  const {

    traceState, nodeErrors, consoleRef,
    logToConsole, handleExecuteTrace, analyzeRecovery, handleResumeFromStep2, handleRetryVector,
  } = useTraceExecution({
    extractionResolution,
    garmentProvider,
    project,
    setProject,
    userCredits,
    setUserCredits,
    supabase,
    onNoCredits: () => setShowNoCreditsModal(true),
    canEditProject: canModifyProject,
  });

  useEffect(() => {
    if (!canModifyProject || !appliedEditRef.current || appliedEditRef.current !== project?.generated_image_url || traceState !== "idle") return;
    appliedEditRef.current = null;
    void handleResumeFromStep2(vectorColors);
  }, [canModifyProject, project?.generated_image_url, traceState, handleResumeFromStep2, vectorColors]);

  // ─── Data Fetching ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const { signal } = controller;
    setProjectLoadError('');
    const fetchData = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (signal.aborted) return;
        if (!session) {
          router.replace("/?login=required");
          return;
        }
        setUser(session.user);

        const projectResponse = await fetch(`/api/workspace-project?id=${encodeURIComponent(projectId)}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
          signal,
        });
        if (projectResponse.status === 401) {
          if (!signal.aborted) router.replace("/?login=required");
          return;
        }
        const projectPayload = await readApiResponse(projectResponse, "Could not load this project. Please try again.");
        if (signal.aborted) return;
        const projData = projectPayload.project;
        if (!projectResponse.ok || !projData) {
          setProjectLoadError(projectPayload.error || "Could not load this project. Please try again.");
          return;
        }
        if (projData.canvas_data?.tool === VECTORIZER_WORKSPACE) {
          router.replace(`/workspace/vectorizer?project=${encodeURIComponent(projectId)}`);
          return;
        }
        setProjectAccess(projectPayload.access);
        setProjectExpiresAt(projectPayload.expiresAt || null);
        setSeparateArtCreditCost(projectPayload.separateArtCreditCost ?? null);
        const recovery = projData.canvas_data?.universal_recovery;
        setProject(recovery ? {
          ...projData,
          recovery_analysis: recovery.analysis || null,
          recovery_status: recovery.status || null,
          recovery_validation: recovery.validation || null,
        } : projData);

        if (new URLSearchParams(window.location.search).get('tool') === 'ai-edit' &&
          projectPayload.access !== 'view' && projData.generated_image_url &&
          ['mockup', 'logo'].includes(projData.trace_type)) setShowAiEdit(true);

        if (projData.trace_type === "upscale") {
          const isLegacyResult = !!projData.generated_image_url
            && !projData.generated_image_url.includes("/projects/")
            && !projData.generated_image_url.includes("/storage/v1/object/");
          setUpscaleStatus(isLegacyResult ? "legacy" : "idle");
        } else if (!projData.generated_image_url && projectPayload.access !== "view"
          && (UNIVERSAL_AVAILABLE || !isUniversalTraceType(projData.trace_type))) {
          setShowCropModal(true);
        }

        if (session?.user) {
          const { data: profile } = await supabase
            .from("profiles").select("credits").eq("id", session.user.id).single();
          if (!signal.aborted && profile) setUserCredits(profile.credits);
        }
      } catch {
        if (!signal.aborted) setProjectLoadError("Could not load this project. Please try again.");
      }
    };
    fetchData();
    return () => controller.abort();
  }, [projectId, projectLoadAttempt, router]);

  useEffect(() => {
    const handleCreditsUpdate = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const { data: profile } = await supabase
          .from("profiles").select("credits").eq("id", session.user.id).single();
        if (profile) setUserCredits(profile.credits);
      }
    };
    window.addEventListener("syncraft:credits-updated", handleCreditsUpdate);
    return () => window.removeEventListener("syncraft:credits-updated", handleCreditsUpdate);
  }, []);

  // Fresh projects show the compact ready state. Restore notices only for saved output.
  useEffect(() => {
    if (!project) return;
    
    if (consoleRef.current && consoleRef.current.children.length === 0) {
      if (project.svg_url) {
        logToConsole(`[Complete] Your artwork and vector are ready.`, "success");
      } else if (project.generated_image_url && project.generated_image_url !== 'REFUNDED') {
        logToConsole(`[Saved artwork] Flat extract loaded. Continue with Syncraft Upscale or Syncraft Vector.`, "normal");
      }
    }
  }, [project, logToConsole, consoleRef]);

  // ─── Download Handlers ────────────────────────────────────────────────────
  const forceDownload = useCallback(async (url, filename) => {
    const link = document.createElement("a");
    const downloadUrl = new URL(url, window.location.origin);
    downloadUrl.searchParams.set("download", filename);
    link.href = downloadUrl.toString();
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, []);

  const handleDownloadSvg = useCallback(async () => {
    if (!project?.svg_url) return;
    const proxyUrl = `/api/proxy?url=${encodeURIComponent(project.svg_url)}`;
    await forceDownload(proxyUrl, `${artworkExportName(project.name)}.svg`);
    trackExport({ tool: project.trace_type, format: "svg" });
  }, [project, forceDownload]);

  // Resolve the final saved image on the server; JPEG is a real conversion.
  const handleDownloadUpscaled = useCallback(async (format = 'png') => {
    if (!project?.id) return;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error('Your login session expired. Please log in again.');
    const response = await fetch('/api/export-image', { method: 'POST', headers: {
      'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`,
    }, body: JSON.stringify({ projectId: project.id, format }) });
    if (!response.ok) { const data = await response.json(); throw new Error(data.error || 'Image export failed.'); }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `${artworkExportName(project.name)}.${format}`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    trackExport({ tool: project.trace_type, format });
  }, [project, forceDownload]);

  const handleDownloadUpscaleProject = useCallback(async () => {
    if (!project?.generated_image_url) return;
    const proxyUrl = `/api/proxy?url=${encodeURIComponent(project.generated_image_url)}`;
    await forceDownload(proxyUrl, `Syncraft_${project.name || "Upscale"}_4X.png`);
    trackExport({ tool: "upscale", format: "4x_png" });
  }, [project, forceDownload]);

  const handleRunUpscale = useCallback(async () => {
    if (!project?.id || upscaleStatus === "processing") return;
    const wasLegacyRepair = upscaleStatus === "legacy";
    const upscaleCredits = wasLegacyRepair ? 0 : CREDIT_COST.upscale;
    trackGenerationStart({ tool: "upscale", credits: upscaleCredits });
    setUpscaleStatus("processing");
    setUpscaleError("");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Your login session expired. Please log in again.");

      const res = await fetch("/api/upscale", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ projectId: project.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        reportCooldown('upscale', res, data);
        if (data.error === "INSUFFICIENT_CREDITS") setShowTopUpModal(true);
        throw new Error(data.error === "UPSCALE_ALREADY_PROCESSING"
          ? "This upscale is already processing. Please refresh in a moment."
          : data.error || "Failed to upscale image");
      }

      setProject(prev => ({
        ...prev,
        generated_image_url: data.upscaledUrl,
        credit_deducted: true,
        refunded: false,
      }));
      const { data: profile } = await supabase
        .from("profiles")
        .select("credits")
        .eq("id", session.user.id)
        .single();
      if (profile) setUserCredits(profile.credits);
      setUpscaleStatus("idle");
      setShowCompare(true);
      trackGenerationSuccess({ tool: "upscale", credits: upscaleCredits });
    } catch (error) {
      trackGenerationFailure({ tool: "upscale", reason: error.message });
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        const { data: profile } = await supabase
          .from("profiles")
          .select("credits")
          .eq("id", session.user.id)
          .single();
        if (profile) setUserCredits(profile.credits);
      }
      setUpscaleError(error.message || "Failed to upscale image");
      setUpscaleStatus(wasLegacyRepair ? "legacy" : "idle");
    }
  }, [project, upscaleStatus]);

  const handleDownloadAll = useCallback(async () => {
    if (!project) return;
    logToConsole("[System] Preparing ZIP...");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Unauthorized");

      const res = await fetch("/api/prepare-zip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ projectId: project.id, format: "all" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to prepare ZIP");

      await forceDownload(
        `/api/proxy?url=${encodeURIComponent(data.zipUrl)}`,
        data.fileName || `${artworkExportName(project.name)}.zip`
      );
      trackExport({ tool: project.trace_type, format: "zip" });
      logToConsole(data.cached ? "[Success] Cached ZIP download started!" : "[Success] ZIP prepared and download started!", "success");
    } catch (err) {
      logToConsole(`[Error] Failed to zip: ${err.message}`, "error");
      throw err;
    }
  }, [project, logToConsole, forceDownload]);

  const handleDownloadPsd = useCallback(async () => {
    if (!project?.svg_url) return;
    logToConsole("[PSD] Preparing rasterized SVG layers...", "normal");
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Your login session expired. Please log in again.");

      const res = await fetch("/api/prepare-psd", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ projectId: project.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to prepare layered PSD");

      setProject((prev) => ({
        ...prev,
        canvas_data: {
          ...(prev.canvas_data || {}),
          layered_psd: {
            ...(prev.canvas_data?.layered_psd || {}),
            url: data.psdUrl,
            source_svg_url: prev.svg_url,
            width: data.width,
            height: data.height,
            layer_count: data.layerCount,
            shape_layer_count: data.shapeLayerCount || 0,
          },
        },
      }));

      await forceDownload(
        `/api/proxy?url=${encodeURIComponent(data.psdUrl)}`,
        `${artworkExportName(project.name)}.psd`,
      );
      trackExport({ tool: project.trace_type, format: "psd" });
      const shapeCount = data.shapeLayerCount || 0;
      const rasterCount = Math.max(0, (data.layerCount || 0) - shapeCount);
      logToConsole(
        data.cached
          ? `[Success] Cached PSD download started (${shapeCount} editable shapes, ${rasterCount} raster layers).`
          : `[Success] PSD created with ${shapeCount} editable shapes and ${rasterCount} raster layers.`,
        "success",
      );
    } catch (error) {
      logToConsole(`[Error] PSD export failed: ${error.message}`, "error");
      throw error;
    }
  }, [project, logToConsole, forceDownload]);

  const handleReferenceCategoryChange = useCallback(async (value) => {
    if (!canModifyProject || project?.trace_type !== 'universal' || traceState !== 'idle' || isSavingReferenceCategory) return;
    const category = normalizeReferenceCategory(value);
    const previous = normalizeReferenceCategory(project.canvas_data?.reference_category);
    if (category === previous) return;
    const savingProjectId = project.id;
    setIsSavingReferenceCategory(true);
    setProject(prev => prev?.id === savingProjectId ? { ...prev, canvas_data: { ...(prev.canvas_data || {}), reference_category: category } } : prev);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Please sign in again to save the category.');
      const response = await fetch('/api/recovery/category', {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: savingProjectId, referenceCategory: category }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || 'Could not save the category.');
    } catch (error) {
      setProject(prev => prev?.id === savingProjectId ? { ...prev, canvas_data: { ...(prev.canvas_data || {}), reference_category: previous } } : prev);
      logToConsole('[Error] ' + error.message, 'error');
    } finally { setIsSavingReferenceCategory(false); }
  }, [canModifyProject, project, traceState, isSavingReferenceCategory, logToConsole]);

  // ─── Trace Execution Wrapper ──────────────────────────────────────────────
  const onExecuteTrace = useCallback(async (vectorColors) => {
    if (!canModifyProject) {
      if (universalUnavailable) logToConsole(`[Unavailable] ${UNIVERSAL_UNAVAILABLE_MESSAGE}`);
      return { success: false };
    }
    if (project?.trace_type === "universal") {
      try {
        await analyzeRecovery();
      } catch (error) {
        logToConsole(`[Error] ${error.message || "Reference analysis failed."}`, "error");
        return;
      }
    }
    const result = await handleExecuteTrace(vectorColors);
    if (result?.success) {
      setShowCompare(true);
    }
  }, [canModifyProject, universalUnavailable, project, analyzeRecovery, handleExecuteTrace, logToConsole]);

  // ─── Crop Handlers ────────────────────────────────────────────────────────
  const handleSkipCrop = useCallback(() => {
    if (!canModifyProject || !project?.original_image_url || project.trace_type === 'universal') return;
    setSkippedCrop({ projectId: project.id, sourceUrl: project.original_image_url });
    setShowCropModal(false);
    logToConsole('[Ready] Using your original image. Choose your model and resolution, then tap ↑ to generate.', 'normal');
  }, [canModifyProject, project?.id, project?.original_image_url, project?.trace_type, logToConsole]);

  const handleCropApplied = useCallback((publicUrl, errorMsg) => {
    if (!canModifyProject) return;
    if (errorMsg) {
      logToConsole(`[Error] Failed to save crop: ${errorMsg}`, "error");
    } else {
      setProject(prev => ({
        ...prev,
        original_image_url: publicUrl,
        generated_image_url: null,
        upscaled_image_url: null,
        svg_url: null,
        recovery_analysis: null,
        recovery_status: null,
        recovery_validation: null,
        canvas_data: prev.canvas_data ? { ...prev.canvas_data, universal_recovery: null } : prev.canvas_data,
      }));
      logToConsole("[Success] Crop applied and saved! You can now re-trace.", "success");
    }
    setIsSavingCrop(false);
  }, [canModifyProject, logToConsole]);

  const handleEraseApplied = useCallback((publicUrl, errorMsg) => {
    if (!canModifyProject) return;
    if (errorMsg) {
      logToConsole(`[Error] Failed to save erased image: ${errorMsg}`, "error");
    } else {
      setProject(prev => ({
        ...prev,
        original_image_url: publicUrl,
        generated_image_url: null,
        upscaled_image_url: null,
        svg_url: null,
        recovery_analysis: null,
        recovery_status: null,
        recovery_validation: null,
      }));
      logToConsole("[Success] Erased noise saved! You can now re-trace.", "success");
    }
  }, [canModifyProject, logToConsole]);

  const handleRemoveBgApplied = useCallback((publicUrl, errorMsg) => {
    if (!canModifyProject) return;
    if (errorMsg) {
      logToConsole(`[Error] Failed to remove background: ${errorMsg}`, "error");
    } else if (publicUrl) {
      setProject(prev => ({
        ...prev,
        original_image_url: publicUrl,
        generated_image_url: null,
        upscaled_image_url: null,
        svg_url: null,
        recovery_analysis: null,
        recovery_status: null,
        recovery_validation: null,
      }));
      // The server charges CREDIT_COST.removeBg — this used to decrement by 1,
      // so the header count disagreed with the actual balance until a reload.
      setUserCredits(prev => (prev !== null ? Math.max(0, prev - CREDIT_COST.removeBg) : prev));
      logToConsole("[Success] Background removed! You can now re-trace.", "success");
    }
  }, [canModifyProject, logToConsole]);

  // Live validity of the current drag — drives the Proceed button's enabled
  // state. Same helper the canvas and the server use, so all three agree.
  const extendPlan = useMemo(() => (
    extendSource ? evaluateExtendIntent({ width: extendSource.width, height: extendSource.height, rawPads: extendPads }) : null
  ), [extendSource, extendPads]);

  const handleEnterExtend = useCallback(() => {
    if (!canModifyProject || !project?.generated_image_url || project.generated_image_url === "REFUNDED") return;
    setExtendPads({ top: 0, right: 0, bottom: 0, left: 0 });
    setExtendSource(null);
    setExtendMode(true);
  }, [canModifyProject, project?.generated_image_url]);

  const handleCancelExtend = useCallback(() => {
    setExtendMode(false);
    setExtendProcessing(false);
  }, []);

  // Runs the actual generation from the current in-canvas crop. Extend replaces
  // the flat extract, invalidating only stages 2 and 3 (the original upload stays
  // put), then chains straight into re-running them since they are free.
  const handleProceedExtend = useCallback(async () => {
    if (!canModifyProject || !project?.id || !extendPlan?.ok || extendProcessing) return;
    setExtendProcessing(true);
    // Log the whole extend run so the activity log isn't silent during the ~30–60s
    // generation (the normal trace logs each step; extend should too).
    logToConsole("[Extend] Generating extended design (this can take 30–60s)...", "normal");
    try {
      const sendExtendRequest = (accessToken) => fetch("/api/extend-design", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ projectId: project.id, pads: extendPads }),
      });

      // Refresh before a paid, long-running action instead of trusting a
      // possibly stale token cached by getSession().
      let { data: refreshData, error: refreshError } = await supabase.auth.refreshSession();
      let token = refreshData?.session?.access_token;
      if (refreshError || !token) {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData?.session?.access_token;
      }
      if (!token) throw new Error("Your session expired. Please log in again.");

      let res = await sendExtendRequest(token);
      // Authentication is checked before credits are touched, so one refreshed
      // retry on 401 is safe and cannot double-charge the user.
      if (res.status === 401) {
        const { data: retryData, error: retryError } = await supabase.auth.refreshSession();
        const retryToken = retryData?.session?.access_token;
        if (!retryError && retryToken) {
          res = await sendExtendRequest(retryToken);
        }
      }
      const rawText = await res.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch {
        throw new Error(!res.ok ? `Server error ${res.status}` : "Invalid response from server.");
      }
      if (!res.ok) throw new Error(data.message || data.error || "Failed to extend design.");

      setProject(prev => ({
        ...prev,
        generated_image_url: data.generated_image_url,
        upscaled_image_url: null,
        svg_url: null,
        zip_url: null,
        zip_signature: null,
        zip_generated_at: null,
      }));
      setUserCredits(prev => (prev !== null ? Math.max(0, prev - CREDIT_COST.extend) : prev));

      logToConsole(`[Extend] Canvas extended to ${data.final.width}×${data.final.height} (${data.aspect_ratio}).`, "success");
      logToConsole("[Extend] Re-running upscale and vectorize (no extra credits)...", "normal");

      // Stay in extend mode through the re-run so the canvas keeps showing the
      // simple extend overlay instead of reverting to the big trace spinner. Only
      // leave once everything is finished. Compare modal deliberately NOT opened —
      // extend is its own flow, kept simple.
      await handleResumeFromStep2(vectorColors);
      setExtendMode(false);
    } catch (err) {
      logToConsole(`[Error] Failed to extend design: ${err.message}`, "error");
      // Stay in extend mode on failure so the crop is preserved for a retry.
    } finally {
      setExtendProcessing(false);
    }
  }, [canModifyProject, project?.id, extendPlan, extendProcessing, extendPads, supabase, logToConsole, handleResumeFromStep2, vectorColors]);

  const handleLogin = useCallback(async () => {
    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/api/auth/callback` },
    });
  }, []);

  const handleLogout = useCallback(async () => {
    await supabase.auth.signOut();
    router.push("/");
  }, [router]);

  // ─── Render ───────────────────────────────────────────────────────────────
  // Format "Saved X minutes ago" for the project bar
  const savedAgo = project?.updated_at
    ? (() => {
        const diff = Math.floor((Date.now() - new Date(project.updated_at)) / 60000);
        if (diff < 1) return "Saved just now";
        if (diff === 1) return "Saved 1 minute ago";
        if (diff < 60) return `Saved ${diff} minutes ago`;
        return "Saved recently";
      })()
    : null;
  const workspaceMode = getWorkspaceMode(project);

  return (
    <div className="app-container">

      {/* ── Top Menu Bar ─────────────────────────────────────────────── */}
      <header
        className="workspace-topbar"
        style={{ "--workspace-accent": workspaceMode.accent }}
      >
        <BackToWorkspace />
        <div className="workspace-mode-title" aria-live="polite">
          <span className="workspace-mode-title__rail" aria-hidden="true" />
          <span className="workspace-mode-title__copy">
            <span className="workspace-mode-title__eyebrow">{workspaceMode.eyebrow}</span>
            <h1 className="workspace-mode-title__heading">{workspaceMode.title}</h1>
          </span>
          <span className="workspace-mode-title__rail workspace-mode-title__rail--end" aria-hidden="true" />
        </div>
        <div className="syncraft-header-controls">
          {isProjectOwner ? (
            <button type="button" className="workspace-share-button" onClick={() => setShowShareModal(true)}>
              <Share2 size={14} aria-hidden="true" />
              <span>Share</span>
            </button>
          ) : projectAccess ? (
            <span className="workspace-access-badge">
              {projectAccess === "edit" ? <Pencil size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
              <span>{projectAccess === "edit" ? "Can edit" : "View only"}</span>
            </span>
          ) : null}
          <AccountCreditMenu
            user={user}
            credits={userCredits}
            onOpenTopUp={() => setShowTopUpModal(true)}
            onSignOut={handleLogout}
          />
        </div>
      </header>




      <main className="main-workspace main-workspace--editor" style={{ padding: 0 }}>
        {/* Split View Workspace */}
        <div className="canvas-area" style={{ padding: 0 }}>
          {!project ? (
            <div className="empty-state">
              {projectLoadError ? (
                <>
                  <h3 role="alert">{projectLoadError}</h3>
                  <button type="button" className="btn-secondary" onClick={() => setProjectLoadAttempt(attempt => attempt + 1)}>Try again</button>
                </>
              ) : <h3>Loading Document...</h3>}
            </div>
          ) : (
            <SplitViewCanvas
              project={project}
              traceState={project.trace_type === "upscale" ? (upscaleStatus === "processing" ? "processing" : "idle") : traceState}
              nodeErrors={project.trace_type === "upscale" ? null : nodeErrors}
              extendMode={canModifyProject && project.trace_type !== "upscale" ? extendMode : false}
              extendPads={extendPads}
              extendSource={extendSource}
              extendProcessing={extendProcessing}
              onExtendPadsChange={setExtendPads}
              onExtendSourceLoad={setExtendSource}
              onUpscaleOutputInvalid={() => {
                setUpscaleStatus("legacy");
                setUpscaleError("The saved upscale is blank. Restore it at no extra charge.");
              }}
              leftControls={
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  {isEditingTitle && canModifyProject ? (
                    <input
                      autoFocus
                      value={editTitleValue}
                      onChange={(e) => setEditTitleValue(e.target.value)}
                      onBlur={async () => {
                        setIsEditingTitle(false);
                        if (!canModifyProject) return;
                        if (editTitleValue.trim() !== project.name) {
                          const { data: { session } } = await supabase.auth.getSession();
                          const response = await fetch('/api/project', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
                            body: JSON.stringify({ projectId: project.id, newName: editTitleValue.trim() }),
                          });
                          if (response.ok) setProject(prev => ({ ...prev, name: editTitleValue.trim() }));
                        }
                      }}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter') {
                          e.target.blur();
                        }
                      }}
                      style={{
                        background: "#0a0a0a",
                        border: "1px solid #fff",
                        color: "#fff",
                        fontSize: "13px",
                        fontWeight: "500",
                        padding: "4px 8px",
                        borderRadius: "4px",
                        outline: "none",
                        width: "200px",
                        letterSpacing: "0.5px"
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={!canModifyProject}
                      aria-label={canModifyProject ? "Rename project" : "Project title"}
                      className="workspace-project-title"
                      title={canModifyProject ? "Rename project" : universalUnavailable ? UNIVERSAL_UNAVAILABLE_MESSAGE : "View-only access"}
                      onClick={() => {
                        if (!canModifyProject) return;
                        setEditTitleValue(project.name || "Untitled Project");
                        setIsEditingTitle(true);
                      }}
                      style={{ display: "flex", alignItems: "center", gap: "6px", cursor: canModifyProject ? "pointer" : "default", padding: "4px 8px", borderRadius: "6px", transition: "all 0.2s", border: 0, background: "transparent", color: "#ccc" }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: "500", color: "inherit", letterSpacing: "0.5px" }}>
                        {project.name || "Untitled Project"}
                      </span>
                      {canModifyProject && <Pencil size={11} color="inherit" />}
                    </button>
                  )}
                  {savedAgo && (
                    <span style={{ fontSize: "10px", color: "#666", marginLeft: "4px" }}>{savedAgo}</span>
                  )}
                </div>
              }
            />
          )}
        </div>

        {/* Right Properties Panel */}
        <WorkspacePropertiesSidebar title={project?.trace_type === "upscale" ? "AI Upscale Settings" : "AI Trace Settings"}>
        {project?.trace_type === "upscale" ? (
          <UpscalePropertiesPanel
            project={project}
            status={upscaleStatus}
            error={upscaleError}
            userCredits={userCredits}
            onGenerate={handleRunUpscale}
            onDownload={handleDownloadUpscaleProject}
            onCompare={() => setShowCompare(true)}
            onOpenTopUp={() => setShowTopUpModal(true)}
            readOnly={!canEditProject}
          />
        ) : (
        <PropertiesPanel
          project={project}
          separateArtCreditCost={separateArtCreditCost}
          traceState={traceState}
          isSavingCrop={isSavingCrop}
          cropSkipped={skippedCrop?.projectId === project?.id && skippedCrop?.sourceUrl === project?.original_image_url}
          userCredits={userCredits}
          consoleRef={consoleRef}
          onExecuteTrace={onExecuteTrace}
          onRetryVector={canModifyProject ? handleRetryVector : undefined}
          onResumeUpscale={canModifyProject ? handleResumeFromStep2 : undefined}
          onDownloadSvg={handleDownloadSvg}
          onDownloadPsd={handleDownloadPsd}
          onDownloadRaster={handleDownloadUpscaled}
          onDownloadAll={handleDownloadAll}
          onOpenCompare={() => setShowCompare(true)}
          onOpenCrop={() => { if (canModifyProject) setShowCropModal(true); }}
          onOpenRemoveBg={() => { if (canModifyProject) setShowRemoveBgModal(true); }}
          onOpenErase={() => { if (canModifyProject) setShowEraseModal(true); }}
          onOpenAiEdit={() => { if (canModifyProject) setShowAiEdit(true); }}
          onOpenTopUp={() => setShowTopUpModal(true)}
          vectorColors={project?.trace_type === "universal" ? "auto" : vectorColors}
          onReferenceCategoryChange={handleReferenceCategoryChange}
          isSavingReferenceCategory={isSavingReferenceCategory}
          onVectorColorsChange={setVectorColors}
          extractionResolution={extractionResolution}
          onExtractionResolutionChange={setExtractionResolution}
          garmentProvider={garmentProvider}
          onGarmentProviderChange={setGarmentProvider}
          extendMode={canModifyProject && extendMode}
          extendProcessing={extendProcessing}
          extendCanProceed={!!extendPlan?.ok}
          onEnterExtend={handleEnterExtend}
          onProceedExtend={handleProceedExtend}
          onCancelExtend={handleCancelExtend}
          readOnly={!canEditProject}
        />
        )}
        </WorkspacePropertiesSidebar>
      </main>

      {/* ── Status Bar ───────────────────────────────────────────────── */}
      <div className="workspace-statusbar">
        <div className="workspace-statusbar__message" role="status" aria-live="polite">
          {project?.trace_type === "upscale" && project.generated_image_url && upscaleStatus !== "legacy" ? (
            <>
              <CheckCircle2 size={14} className="workspace-statusbar__success-icon" aria-hidden="true" />
              <span className="workspace-statusbar__title">Upscale complete</span>
              <span className="workspace-statusbar__detail">Result ready to download</span>
            </>
          ) : project?.svg_url ? (
            <>
              <CheckCircle2 size={14} className="workspace-statusbar__success-icon" aria-hidden="true" />
              <span className="workspace-statusbar__title">Vectorization complete</span>
              <span className="workspace-statusbar__detail">Your vector is ready to download</span>
            </>
          ) : project?.trace_type === "upscale" ? (
            <span className="workspace-statusbar__title workspace-statusbar__title--neutral">
              {upscaleStatus === "processing" ? "Processing upscale…" : upscaleStatus === "legacy" ? "Legacy result needs restoration" : "Ready"}
            </span>
          ) : project ? (
            <span className="workspace-statusbar__title workspace-statusbar__title--neutral">
              {traceState !== "idle" ? "Processing trace…" : "Ready"}
            </span>
          ) : null}
        </div>
        <button type="button" onClick={() => setShowShortcuts(true)} className="workspace-statusbar__help">
          Need help?
        </button>
      </div>

      {/* ─── Modals ─────────────────────────────────────────────────────────── */}
      {showAiEdit && canModifyProject && (
        <ArtworkEditModal
          project={project}
          supabase={supabase}
          userCredits={userCredits}
          onClose={() => setShowAiEdit(false)}
          onProjectUpdated={(updated) => {
            if (!canModifyProject) return;
            appliedEditRef.current = updated.generated_image_url;
            setProject(updated);
            logToConsole("[AI Edit] Edit applied. Preparing HD artwork and vector exports…", "success");
          }}
          onCreditsUpdated={() => window.dispatchEvent(new Event("syncraft:credits-updated"))}
          onOpenTopUp={() => setShowTopUpModal(true)}
        />
      )}
      <CropModal
        show={showCropModal && canModifyProject}
        project={project}
        supabase={supabase}
        onClose={() => setShowCropModal(false)}
        onSkipCrop={handleSkipCrop}
        onCropApplied={handleCropApplied}
        onLoginRequired={handleLogin}
      />

      <EraseModal
        show={showEraseModal && canModifyProject}
        project={project}
        supabase={supabase}
        onClose={() => setShowEraseModal(false)}
        onEraseApplied={handleEraseApplied}
        onLoginRequired={handleLogin}
      />

      <RemoveBgModal
        show={showRemoveBgModal && canModifyProject}
        project={project}
        supabase={supabase}
        onClose={() => setShowRemoveBgModal(false)}
        onRemoveBgApplied={handleRemoveBgApplied}
      />

      <CompareModal
        show={showCompare}
        project={project}
        onClose={() => setShowCompare(false)}
      />

      <NoCreditsModal
        show={showNoCreditsModal}
        onClose={() => setShowNoCreditsModal(false)}
        onTopUp={() => setShowTopUpModal(true)}
      />

      <TopUpModal
        show={showTopUpModal}
        user={user}
        supabase={supabase}
        onClose={() => setShowTopUpModal(false)}
      />

      <ShortcutsModal
        show={showShortcuts}
        onClose={() => setShowShortcuts(false)}
      />

      <ShareProjectModal
        show={showShareModal && isProjectOwner}
        project={project}
        user={user}
        supabase={supabase}
        expiresAt={projectExpiresAt}
        onClose={() => setShowShareModal(false)}
      />
    </div>
  );
}
