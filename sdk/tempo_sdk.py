"""
Tempo Plugin SDK for Python (zero external dependencies).

Example:
    from tempo_sdk import TempoPlugin

    plugin = TempoPlugin("weather_helper")

    @plugin.tool("get_weather")
    def get_weather(args, ctx):
        city = args.get("city", "Moscow")
        return {"city": city, "summary": f"Sunny in {city}"}

    if __name__ == "__main__":
        plugin.run()
"""

from __future__ import annotations

import json
import os
import sys
from dataclasses import dataclass
from typing import Any, Callable, Dict


@dataclass(frozen=True)
class PluginContext:
    plugin_id: str
    plugin_dir: str
    tool_name: str


ToolHandler = Callable[[Dict[str, Any], PluginContext], Any]


class TempoPlugin:
    def __init__(self, plugin_id: str | None = None) -> None:
        self.plugin_id = plugin_id or os.environ.get("TEMPO_PLUGIN_ID", "unknown")
        self._handlers: Dict[str, ToolHandler] = {}

    def tool(self, name: str) -> Callable[[ToolHandler], ToolHandler]:
        def decorator(fn: ToolHandler) -> ToolHandler:
            self._handlers[name] = fn
            return fn

        return decorator

    def dispatch(self, request: Dict[str, Any]) -> Dict[str, Any]:
        tool_name = str(request.get("tool") or os.environ.get("TEMPO_TOOL_NAME", ""))
        args = request.get("args")
        if not isinstance(args, dict):
            args = {}
        ctx = PluginContext(
            plugin_id=str(request.get("pluginId") or self.plugin_id),
            plugin_dir=str(request.get("pluginDir") or os.environ.get("TEMPO_PLUGIN_DIR", os.getcwd())),
            tool_name=tool_name,
        )
        handler = self._handlers.get(tool_name)
        if handler is None:
            return {"ok": False, "error": f"Unknown tool '{tool_name}' in plugin '{ctx.plugin_id}'"}
        try:
            result = handler(args, ctx)
            return {"ok": True, "result": result}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def run(self) -> None:
        raw = sys.stdin.read().lstrip("\ufeff").strip()
        try:
            req = json.loads(raw) if raw else {}
            if not isinstance(req, dict):
                req = {}
        except Exception as exc:
            print(json.dumps({"ok": False, "error": f"Invalid JSON input: {exc}"}, ensure_ascii=False))
            return

        resp = self.dispatch(req)
        print(json.dumps(resp, ensure_ascii=False))
