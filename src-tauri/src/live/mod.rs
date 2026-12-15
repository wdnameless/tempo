//! Gemini Live voice control integration for Tempo.

pub mod annotate;
pub mod audio;
pub mod checkpoints;
pub mod commands;
pub mod dispatch;
pub mod executor;
pub mod fast_commands;
pub mod fs_tools;
pub mod git_tools;
pub mod grounding;
pub mod hermes;
pub mod manager;
pub mod mcp;
pub mod models;
pub mod os;
pub mod paseo;
pub mod self_config;
pub mod session;
pub mod session_loop;
pub mod takeover;
pub mod task_ledger;
mod task_runner;
pub mod types;
pub mod vision;
pub mod web;

pub use commands::{
    default_tool_declarations, live_agent_level, live_arm_os, live_cancel_job, live_check_key,
    live_clear_annotations, live_confirm, live_has_executor_key, live_inject_context,
    live_list_executor_models, live_list_monitors, live_mic_level, live_send_text,
    live_set_executor_key, live_set_key, live_set_mic_muted, live_set_vision,
    live_set_vision_target, live_set_volume, live_settings_get, live_settings_set, live_start,
    live_status, live_stop, live_task_approve, live_task_cancel, live_task_create,
    live_task_rollback, live_tasks_clear_finished, live_tasks_list, live_tool_result,
    live_tools_register, live_tools_unregister, live_trigger_takeover, merge_tool_declarations,
    merged_tool_declarations, push_tool_update, validate_declarations,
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
    WorkerHandle,
};
