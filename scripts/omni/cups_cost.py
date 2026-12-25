"""List-price estimate for the single 10s, 720p Omni 1.2 Flash pilot.

Use the final interaction's usage once. Do not sum usage across polls.
https://ai.google.dev/gemini-api/docs/pricing#gemini-omni-1.2-flash
https://ai.google.dev/api/interactions-api
"""

VIDEO_TOKENS = 10 * 5_792
# Half-microdollars per token. Keep all arithmetic integral until serialization.
INPUT = 3        # $1.50/M, text and JPEG
TEXT = 18        # $9/M, text and thoughts
VIDEO = 24       # $12/M, video with native audio
SCALE = 2_000_000


def _count(value):
    return value if type(value) is int and 0 <= value <= 2_147_483_647 else None


def _parts(items):
    """Return None for a malformed breakdown. Never include untrusted strings."""
    if not isinstance(items, list):
        return None
    counts = {}
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get('modality'), str):
            return None
        name = item['modality'].lower()
        count = _count(item.get('tokens'))
        if count is None or name in counts or name not in ('image', 'text', 'video', 'audio', 'document'):
            return None
        if count:
            counts[name] = count
    return counts


def summarize(usage: dict) -> dict:
    """Summarize REST usage. Unknown amounts stay null, irrespective of credits.

    The fallback covers only the expected completed clip, never a charge for a
    failed or unreported request. Missing or inconsistent totals are not billed
    by this helper. The caller can compare the estimate to Google billing.
    """
    u = usage if isinstance(usage, dict) else {}
    inputs = _parts(u.get('input_tokens_by_modality', []))
    outputs = _parts(u.get('output_tokens_by_modality', []))
    prompt = _count(u.get('total_input_tokens'))
    output = _count(u.get('total_output_tokens'))
    thought = _count(u.get('total_thought_tokens'))
    total = _count(u.get('total_tokens'))
    if inputs and 'total_input_tokens' not in u:
        prompt = sum(inputs.values())
    if outputs and 'total_output_tokens' not in u:
        output = sum(outputs.values())

    # With no breakdown, infer video only when the count exactly matches this
    # pilot. Never charge both the total output and its component counts.
    inferred = outputs == {} and output == VIDEO_TOKENS
    if inferred:
        outputs = {'video': VIDEO_TOKENS}
    video = outputs.get('video') if outputs else None
    text = outputs.get('text', 0) if outputs else None
    if ('total_thought_tokens' not in u and prompt and output and
            total == prompt + output):
        thought = 0

    complete = bool(
        prompt and video and thought is not None
        and inputs is not None and inputs.keys() <= {'text', 'image'}
        and (not inputs or sum(inputs.values()) == prompt)
        and outputs.keys() <= {'video', 'text'} and sum(outputs.values()) == output
        and ('total_tokens' not in u or total == prompt + output + thought)
        and _count(u.get('total_cached_tokens', 0)) == 0
        and _count(u.get('total_tool_use_tokens', 0)) == 0
    )
    return {
        'input_tokens': prompt, 'output_tokens': output, 'video_tokens': video,
        'text_tokens': text, 'thought_tokens': thought, 'total_tokens': total,
        'input_usd': prompt * INPUT / SCALE if prompt is not None else None,
        'video_usd': video * VIDEO / SCALE if video is not None else None,
        'text_usd': text * TEXT / SCALE if text is not None else None,
        'thought_usd': thought * TEXT / SCALE if thought is not None else None,
        'estimated_usd': (prompt * INPUT + video * VIDEO + (text + thought) * TEXT) / SCALE
                         if complete else None,
        'video_only_fallback_usd': VIDEO_TOKENS * VIDEO / SCALE,
        'video_tokens_inferred': inferred,
        'usage_complete': complete,
    }
