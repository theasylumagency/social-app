"""Read the approved UNDA two-cup feed image, without a Meta token or a media URL."""
import binascii
import os
import socket
import struct
import subprocess
import sys


POST_ID = '52ca64c7-4b50-42bd-bfe5-b7bf9524c36f'
PAGE_ID = '1549294398259662'
MAX_BYTES = 4_000_000

# FacebookStore.draft hashes JSON.stringify([message, mime]) followed by the
# exact JPEG bytes. Check it in Postgres so only the photo leaves the database.
SQL = f"""
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL statement_timeout = '5s';
SELECT encode(p.photo, 'hex')
FROM public.facebook_posts p
JOIN public.facebook_spaces s ON s.space = p.space
JOIN public.brands b ON b.id = s.brand_id
JOIN public.workspaces w ON w.id = b.workspace_id AND w.owner_user_id = s.owner_id
WHERE p.id = '{POST_ID}'::uuid AND p.page->>'id' = '{PAGE_ID}'
  AND s.expires_at IS NULL
  AND p.status = 'published' AND p.published_at IS NOT NULL AND p.post_id IS NOT NULL
  AND NOT p.photo_story AND p.cards IS NULL
  AND p.message LIKE '%ორი ერთნაირი ჭიქა%' AND p.message LIKE '%ლურჯი ზოლი%'
  AND p.mime = 'image/jpeg' AND octet_length(p.photo) BETWEEN 1 AND {MAX_BYTES}
  AND p.content_hash = sha256(
    convert_to('[' || to_json(p.message)::text || ',"image/jpeg"]', 'UTF8') || p.photo
  );
COMMIT;
""".encode('utf-8')


def _check_scope():
    if not (sys.flags.isolated and os.geteuid() == os.getegid() == 0
            and os.environ.get('SUDO_USER') == 'ubuntu'
            and socket.gethostname().split('.')[0] == 'unda-prod-01'):
        raise RuntimeError('OMNI_SOURCE_UNAVAILABLE')


def _portrait_jpeg(data):
    # The publishing path already decoded and re-encoded this image with sharp.
    # Check its frame dimensions and scan header without transforming the input.
    if not data.startswith(b'\xff\xd8\xff') or not data.endswith(b'\xff\xd9'):
        return False
    pos = 2
    frame = False
    while pos + 4 <= len(data) - 2:
        marker, code, length = struct.unpack_from('>BBH', data, pos)
        end = pos + 2 + length
        if marker != 255 or length < 2 or end > len(data) - 2:
            return False
        if code in (0xc0, 0xc2):
            if frame or length < 8:
                return False
            depth, h, w, channels = struct.unpack_from('>BHHB', data, pos + 4)
            if not (depth == 8 and channels in (1, 3) and length == 8 + 3 * channels
                    and 0 < w < h <= 2048 and 5 * w == 4 * h):
                return False
            frame = True
        elif code == 0xda:
            return frame and length >= 8 and end < len(data) - 2
        pos = end
    return False


def load_photo() -> bytes:
    """Return the one approved JPEG, or fail closed before a generation request."""
    _check_scope()
    try:
        result = subprocess.run(
            ['/usr/bin/sudo', '-nHu', 'unda', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin',
             'LANG=C.UTF-8', 'PGCLIENTENCODING=UTF8', '/usr/bin/psql', '-XqAtw',
             '-v', 'ON_ERROR_STOP=1', '-d', 'unda'],
            input=SQL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd='/',
            env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}, timeout=12)
        row = result.stdout.removesuffix(b'\n')
        if result.returncode == 0 and 0 < len(row) <= 2 * MAX_BYTES:
            photo = binascii.unhexlify(row)  # Reject multiple rows or unexpected output.
            if _portrait_jpeg(photo):
                return photo
    except (OSError, subprocess.SubprocessError, binascii.Error):
        pass
    raise RuntimeError('OMNI_SOURCE_UNAVAILABLE')
