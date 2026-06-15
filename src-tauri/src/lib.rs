// =============================================================================
// NotesApp — Rust Backend (Tauri v2)
// =============================================================================
// Architecture:
//   - All data lives under AppLocalData/notesapp/{notes,images}/
//   - Notes are stored as individual JSON files keyed by UUID
//   - Images are saved as binary files, returned as local paths for asset://
//   - CloseRequested is intercepted in Rust → emits "save-and-close" to frontend
//   - Frontend flushes unsaved content, then invokes `close_app` to exit
// =============================================================================

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use uuid::Uuid;
use chrono::{DateTime, Utc};
use tauri::{Emitter, Manager, WindowEvent};

// ---------- Atomic flag to prevent duplicate close-event spam ----------
static CLOSING: AtomicBool = AtomicBool::new(false);

// ---------- Data model ----------

#[derive(Serialize, Deserialize, Clone)]
pub struct Note {
    id: String,
    title: String,
    content: String,         // Raw innerHTML from the editor
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

// ---------- Helpers ----------

/// Resolve the notes storage directory, creating it if needed.
fn notes_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?;
    let dir = base.join("notes");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Resolve the images storage directory, creating it if needed.
fn images_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?;
    let dir = base.join("images");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

// ---------- Note CRUD commands ----------

/// Save or update a note. If `id` is None a new UUID is minted.
#[tauri::command]
fn save_note(
    app: tauri::AppHandle,
    id: Option<String>,
    title: &str,
    content: &str,
) -> Result<Note, String> {
    let now = Utc::now();
    let dir = notes_dir(&app)?;

    let note = if let Some(existing_id) = id {
        let path = dir.join(format!("{}.json", existing_id));
        if path.exists() {
            // Update existing note, preserving created_at
            let data = fs::read_to_string(&path).map_err(|e| e.to_string())?;
            let mut existing: Note =
                serde_json::from_str(&data).map_err(|e| e.to_string())?;
            existing.title = title.to_string();
            existing.content = content.to_string();
            existing.updated_at = now;
            existing
        } else {
            // ID provided but file missing — create fresh
            Note {
                id: existing_id,
                title: title.to_string(),
                content: content.to_string(),
                created_at: now,
                updated_at: now,
            }
        }
    } else {
        Note {
            id: Uuid::new_v4().to_string(),
            title: title.to_string(),
            content: content.to_string(),
            created_at: now,
            updated_at: now,
        }
    };

    let path = dir.join(format!("{}.json", note.id));
    let json = serde_json::to_string_pretty(&note).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(note)
}

/// Load a single note by ID.
#[tauri::command]
fn load_note(app: tauri::AppHandle, id: &str) -> Result<Note, String> {
    let path = notes_dir(&app)?.join(format!("{}.json", id));
    let data = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&data).map_err(|e| e.to_string())
}

/// List all notes, sorted newest-first by updated_at.
#[tauri::command]
fn list_notes(app: tauri::AppHandle) -> Result<Vec<Note>, String> {
    let dir = notes_dir(&app)?;
    let mut notes: Vec<Note> = Vec::new();

    if dir.exists() {
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.path().extension().map_or(false, |ext| ext == "json") {
                if let Ok(data) = fs::read_to_string(entry.path()) {
                    if let Ok(note) = serde_json::from_str::<Note>(&data) {
                        notes.push(note);
                    }
                }
            }
        }
    }

    notes.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(notes)
}

/// Delete a note by ID.
#[tauri::command]
fn delete_note(app: tauri::AppHandle, id: &str) -> Result<(), String> {
    let path = notes_dir(&app)?.join(format!("{}.json", id));
    if path.exists() {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ---------- Image handling ----------

/// Receive image bytes as a base64-encoded string from the frontend,
/// decode and persist to disk, then return the absolute file path so the
/// frontend can render it via the Tauri asset protocol.
#[tauri::command]
fn save_image(
    app: tauri::AppHandle,
    data: Vec<u8>,
    extension: String,
) -> Result<String, String> {
    let dir = images_dir(&app)?;
    let filename = format!("{}.{}", Uuid::new_v4(), extension);
    let path = dir.join(&filename);
    fs::write(&path, &data).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

// ---------- Close lifecycle ----------

/// Called by the frontend after it has flushed all unsaved data.
/// Terminates the process cleanly.
#[tauri::command]
fn close_app(app: tauri::AppHandle) {
    app.exit(0);
}

// ---------- Tauri entry point ----------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            save_note,
            load_note,
            list_notes,
            delete_note,
            save_image,
            close_app,
        ])
        // ── Intercept the window close event ──
        // When the user clicks X / ALT+F4 / taskbar close, we:
        //   1. Prevent the default close behaviour
        //   2. Emit "save-and-close" to the frontend
        //   3. The frontend saves, then invokes close_app()
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Guard: if we are already in the closing flow, bail out
                if CLOSING.load(Ordering::SeqCst) {
                    return;
                }
                api.prevent_close();
                CLOSING.store(true, Ordering::SeqCst);

                // Signal the frontend to flush its editor buffer
                let _ = window.emit("save-and-close", ());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
