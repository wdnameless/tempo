//! Gemini Live voice control integration for Tempo.

pub mod adaptive_profile;
pub mod ambient_filter;
pub mod annotate;
pub mod audio;
pub mod background;
pub mod cdp;
pub mod checkpoints;
pub mod commands;
pub mod context;
pub mod desktop_act;
pub mod disclosure;
pub mod dispatch;
pub mod done_proof;
mod duplex;
pub mod escalation;
pub mod escape_hook;
pub mod executor;
pub mod fast_commands;
pub mod flight_log;
pub mod fs_tools;
pub mod git_tools;
pub mod grounding;
pub mod hermes;
pub mod hud;
pub mod layout_guard;
pub mod local_cua;
pub mod local_voice;
pub mod manager;
pub mod mcp;
pub mod mcp_server;
pub mod memory;
pub mod models;
pub mod modes;
mod observation;
pub mod obsidian;
pub mod open_links;
mod verify;
pub mod os;
pub mod paseo;
pub mod planner;
pub mod privacy;
mod processes;
pub mod progress;
pub mod recover;
pub mod redact;
pub mod safety;
pub mod safety_deny;
pub mod scope;
pub mod self_config;
pub mod session;
pub mod session_loop;
pub mod som;
pub mod takeover;
pub mod task_ledger;
mod task_runner;
pub mod telemetry;
pub mod types;
pub mod uia;
pub mod vision;
pub mod virtual_stand;
pub mod web;

pub use ambient_filter::AmbientFilterMode;
pub use commands::{
    default_tool_declarations, live_agent_level, live_arm_os, live_cancel_job, live_check_key,
    live_clear_annotations, live_confirm, live_get_ambient_context, live_has_executor_key,
    live_has_hindsight_key, live_hindsight_recall, live_hindsight_reflect, live_hindsight_retain,
    live_hindsight_test, live_custom_memory_test, live_memory_import_and_test, live_pick_memory_file,
    live_pick_mcp_config_file, live_import_mcp_file, live_test_mcp_server, live_doctor,
    live_diag_info, live_diag_recent, live_diag_open_folder, live_diag_clear,
    live_hud_clear_transcripts, live_hud_move_by, live_hud_resize,
    live_hud_transcripts,
    live_inject_context, live_list_executor_models,
    live_list_monitors, live_local_cua_apply_profile, live_local_cua_cancel_pull,
    live_local_cua_delete_model, live_local_cua_install_runtime, live_local_cua_probe,
    live_local_cua_pull_model, live_local_cua_search_hf, live_mic_level, live_prepare_hud, live_rules_add, live_rules_clear,
    live_rules_list, live_rules_remove, live_send_text, live_set_executor_key,
    live_user_rules_get, live_user_rules_sync,
    live_adaptive_profile_get, live_adaptive_profile_set_enabled,
    live_adaptive_profile_add_item, live_adaptive_profile_delete_item,
    live_adaptive_profile_clear,
    live_set_hindsight_key, live_set_key, live_set_mic_muted, live_set_vision,
    live_set_speech_rate, live_set_vision_target, live_set_volume, live_settings_get,
    live_settings_set, live_start,
    live_status, live_stop, live_stop_narration, live_switch_voice, live_task_approve, live_task_cancel,
    live_task_create,
    live_task_rollback, live_tasks_clear_finished, live_tasks_list, live_telemetry_get,
    live_toggle_hud, live_tool_result, live_tools_register, live_tools_unregister,
    live_trigger_takeover, merge_tool_declarations, merged_tool_declarations, push_tool_update,
    validate_declarations,
};
#[doc(hidden)]
pub use commands::*;
pub use manager::LiveManager;
pub use models::LiveModelOption;
pub use types::{
    bound_text, emit_job, guard, route_tool_call, AccessLevel, CancelScope, ExecutorMode,
    ExecutorProvider, GuardClass, GuardVerdict, InterruptionMode, KeyCheck, LiveError,
    LiveErrorCode, LiveJobEvent, LiveJobKind, LiveJobRecord, LiveJobStatus, LiveJobs, LiveSession,
    LiveSettings, LiveState, LiveStatus, OutboundMsg, PendingOsAction, PendingTool, Tier,
    VoiceTransport, WorkerHandle,
};
