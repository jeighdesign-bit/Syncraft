import { NextResponse } from "next/server";
import { authenticateRequest, getProjectAccess, projectExpiresAt } from "@/lib/projectAccess";
import { adobeDownloadUrl } from "@/lib/adobe/config.mjs";
import { pilotEnabled } from "@/lib/objectLayers/review.mjs";
import { getSeparateArtSettings } from "@/lib/objectLayers/settings.mjs";

export async function GET(request) {
  const { user, error, unavailable } = await authenticateRequest(request);
  if (!user) return NextResponse.json({ error: error || "Unauthorized" }, { status: unavailable ? 503 : 401 });

  const projectId = new URL(request.url).searchParams.get("id");
  if (!projectId) return NextResponse.json({ error: "Project ID is required" }, { status: 400 });

  const result = await getProjectAccess(user.id, projectId);
  if (!result.project) {
    return NextResponse.json({ error: result.error }, { status: 403 });
  }

  return NextResponse.json({
    project: { ...result.project, adobePluginsAvailable: Boolean(adobeDownloadUrl()) },
    separateArtCreditCost: pilotEnabled ? getSeparateArtSettings().creditCost : null,
    access: result.access,
    expiresAt: projectExpiresAt(result.project)?.toISOString() || null,
  });
}

