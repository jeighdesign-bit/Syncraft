"use client";

import { memo, useState } from "react";
import { ImageIcon, MoreVertical, Edit3, Trash2, Check, X, Search, ShieldAlert, Clock } from "lucide-react";
import { SEPARATE_ART_TOOL } from "@/lib/objectLayers/review.mjs";
import { VECTORIZER_WORKSPACE } from "@/lib/recraftVectorizer.mjs";

function projectFeature({ canvas_data, trace_type }) {
  // Standalone tools can share the same underlying trace type.
  switch (canvas_data?.tool) {
    case SEPARATE_ART_TOOL: return "Separate Art";
    case VECTORIZER_WORKSPACE: return "Vectorizer";
    case "logo_studio": return "Logo Studio";
  }
  switch (trace_type) {
    case "mockup": return "Garment Extraction";
    case "logo": return "Logo Extraction";
    case "universal": return "Universal Extraction";
    case "upscale": return "Image Upscaling";
    case "bg_remover": return "Background Removal";
    default: return "";
  }
}

const RecentProjects = memo(function RecentProjects({
  user,
  isLoadingProjects,
  recentProjects,
  editingId,
  editValue,
  setEditValue,
  openMenuId,
  setOpenMenuId,
  onNavigate,
  onStartEditing,
  onCancelEditing,
  onSaveRename,
  onConfirmDelete,
}) {
  const [searchQuery, setSearchQuery] = useState("");

  if (isLoadingProjects) {
    return (
      <div className="recent-projects">
        <h3>Your Workspace</h3>
        <div className="recent-grid">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="recent-card skeleton-card">
              <div className="skeleton-thumb"></div>
              <div className="skeleton-info">
                <div className="skeleton-text"></div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (recentProjects.length > 0) {
    const filteredProjects = recentProjects.filter(p => p.name.toLowerCase().includes(searchQuery.toLowerCase()));

    return (
      <div className="recent-projects">
        <div className="recent-projects-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "20px" }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <h3 style={{ margin: 0, marginBottom: "4px", borderBottom: "none", paddingBottom: 0, fontSize: "16px", color: "#fff", fontWeight: "700" }}>YOUR WORKSPACE</h3>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", color: "#666", fontSize: "11px", fontWeight: "500", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              <Clock size={11} /> Auto-deleted after 3 days
            </div>
          </div>
          <div style={{ position: "relative", width: "260px" }}>
            <Search size={14} color="#666" aria-hidden="true" style={{ position: "absolute", left: "14px", top: "50%", transform: "translateY(-50%)" }} />
            <input 
              type="text" 
              aria-label="Search recent projects"
              placeholder="Search projects..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{
                width: "100%",
                background: "#161616",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                color: "#e0e0e0",
                padding: "10px 14px 10px 38px",
                borderRadius: "99px",
                fontSize: "13px",
                outline: "none",
                transition: "all 0.25s ease-out"
              }}
              onFocus={(e) => { e.target.style.borderColor = "#d4ff59"; e.target.style.background = "#1a1a1a"; e.target.style.boxShadow = "0 0 0 3px rgba(212, 255, 89, 0.1)"; }}
              onBlur={(e) => { e.target.style.borderColor = "rgba(255, 255, 255, 0.1)"; e.target.style.background = "#161616"; e.target.style.boxShadow = "none"; }}
            />
          </div>
        </div>

        {/* Privacy Notice for main projects */}
        <div className="recent-privacy-notice">
          <span className="recent-privacy-icon">
            <ShieldAlert size={19} strokeWidth={1.8} color="#d4ff59" aria-hidden="true" />
          </span>
          <div style={{ minWidth: 0 }}>
            <p className="recent-privacy-title">Your designs stay yours</p>
            <p className="recent-privacy-copy">You keep the rights you hold to your uploads, and Syncraft never sells them. Project files are scheduled for deletion within 3 days.</p>
          </div>
        </div>

        {filteredProjects.length === 0 ? (
          <div style={{ padding: "40px 0", textAlign: "center", color: "#666", fontSize: "14px", background: "#1a1a1a", border: "1px dashed #333", borderRadius: "0" }}>
            No projects found matching "{searchQuery}"
          </div>
        ) : (
          <div className="recent-grid">
            {filteredProjects.map(proj => {
              const feature = projectFeature(proj);
              return (
              <div
                key={proj.id}
                className="recent-card"
                role="link"
                tabIndex={0}
                aria-label={`Open project ${proj.name}${feature ? `, ${feature}` : ""}`}
                onClick={() => onNavigate(proj)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onNavigate(proj);
                  }
                }}
              >
              <div className="recent-thumb" style={{
                  backgroundImage: proj.original_image_url
                    ? `url(/api/proxy?url=${encodeURIComponent(proj.original_image_url)})`
                    : 'none',
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                }}></div>
                <div className="recent-info">
                  
                  {editingId === proj.id ? (
                    <div className="inline-edit" onClick={(e) => e.stopPropagation()}>
                      <input 
                        type="text" 
                        value={editValue} 
                        onChange={(e) => setEditValue(e.target.value)} 
                        onKeyDown={(e) => e.key === 'Enter' && onSaveRename(e, proj.id)}
                        autoFocus
                      />
                      <button type="button" aria-label={`Save new name for ${proj.name}`} onClick={(e) => onSaveRename(e, proj.id)} className="save-btn"><Check size={14} aria-hidden="true" /></button>
                      <button type="button" aria-label="Cancel renaming" onClick={onCancelEditing} className="cancel-btn"><X size={14} aria-hidden="true" /></button>
                    </div>
                  ) : (
                    <>
                      <div className="recent-caption">
                        {feature && <div className="recent-feature">{feature}</div>}
                        <div className="recent-name" title={proj.name}>{proj.name}</div>
                      </div>
                      <div className="menu-container" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="dots-btn"
                          aria-label={`Actions for ${proj.name}`}
                          aria-haspopup="menu"
                          aria-expanded={openMenuId === proj.id}
                          onClick={() => setOpenMenuId(openMenuId === proj.id ? null : proj.id)}
                        ><MoreVertical size={16} aria-hidden="true" /></button>
                        {openMenuId === proj.id && (
                          <div className="dropdown-menu" role="menu">
                            <button type="button" role="menuitem" onClick={(e) => onStartEditing(e, proj)}><Edit3 size={14} aria-hidden="true" /> Rename</button>
                            <button type="button" role="menuitem" onClick={(e) => onConfirmDelete(e, proj)} className="delete-option"><Trash2 size={14} aria-hidden="true" /> Delete</button>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (user) {
    return (
      <div className="recent-projects" style={{ textAlign: "center", padding: "40px 0", background: "#1a1a1a", border: "1px dashed #333", marginTop: "24px" }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: "16px" }}>
          <div style={{ background: "#222", padding: "16px", borderRadius: "50%", border: "1px solid #333" }}>
            <ImageIcon size={32} color="#555" />
          </div>
        </div>
        <p style={{ color: "#888", fontSize: "14px", margin: 0 }}>No projects yet. Upload a design above to start your first trace.</p>
      </div>
    );
  }

  return null;
});

export default RecentProjects;
