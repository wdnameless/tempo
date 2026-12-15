import os
import sys

# Allow importing tempo_sdk.py from sdk/ when run directly from examples
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
from tempo_sdk import TempoPlugin  # noqa: E402

plugin = TempoPlugin("hello_python")


@plugin.tool("greet")
def greet(args, ctx):
    name = args.get("name") or "World"
    return {"greeting": f"Hello, {name}! (from {ctx.plugin_id})"}


if __name__ == "__main__":
    plugin.run()
