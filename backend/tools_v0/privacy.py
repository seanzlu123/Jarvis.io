"""Keep provider transport/debug logging content-free during tool work."""
import contextvars
import functools
import logging

_private_transport = contextvars.ContextVar("jarvis_tool_transport", default=False)


class MetadataOnly(logging.Filter):
    def filter(self, record):
        if _private_transport.get():
            record.msg, record.args = "Tool transport event (content omitted)", ()
            record.exc_info = record.exc_text = record.stack_info = None
        return True


for _name in ("httpx", "httpcore.connection", "httpcore.http11", "httpcore.http2", "httpcore.proxy", "httpcore.socks"):
    logging.getLogger(_name).addFilter(MetadataOnly())
# MCP logs complete protocol messages at DEBUG, including arguments and server
# content. App-owned tool events provide the safe observability instead.
_mcp_logger = logging.getLogger("mcp")
_mcp_logger.addHandler(logging.NullHandler())
_mcp_logger.propagate = False


def protect_sdk_loggers():
    # Some SDK/host logging configurations attach handlers directly to child
    # loggers, bypassing parent propagation settings. Sanitize at the source.
    for name in list(logging.root.manager.loggerDict):
        if name.startswith("mcp."):
            logger = logging.getLogger(name)
            if not any(isinstance(f, MetadataOnly) for f in logger.filters):
                logger.addFilter(MetadataOnly())


def private_transport(function):
    @functools.wraps(function)
    async def wrapped(*args, **kwargs):
        protect_sdk_loggers()
        token = _private_transport.set(True)
        try:
            return await function(*args, **kwargs)
        finally:
            _private_transport.reset(token)
    return wrapped
