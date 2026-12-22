import type { AuthEmail } from "./email"

export type EmailCopy = {
  subject: string
  preview: string
  title: string
  intro: string
  action: string
  validity?: string
  detailTitle: string
  details: string[]
  notice: string
}

const contact = "hello@unda.pro"
const font = "'Noto Sans Georgian', 'Segoe UI', Arial, sans-serif"
const table = 'role="presentation" border="0" cellpadding="0" cellspacing="0"'
const full = `${table} width="100%"`

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

export function renderEmail(to: string, url: string, copy: EmailCopy): AuthEmail & { html: string } {
  const { subject, preview, title, intro, action, validity, detailTitle, details, notice } = copy
  const text = [
    "UNDA", title, intro, `${action}\n${url}`, validity, [detailTitle, ...details].join("\n"),
    notice, `დახმარება გჭირდება? მოგვწერე მისამართზე ${contact}`,
  ].filter(Boolean).join("\n\n")

  const href = escape(url)
  const html = `<!doctype html>
<html lang="ka" dir="ltr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <meta name="x-apple-disable-message-reformatting">
  <title>${escape(subject)}</title>
  <style>
    table { border-spacing:0; mso-table-lspace:0; mso-table-rspace:0 }
    a:focus-visible { outline:3px solid #4584cd; outline-offset:3px }
    @media only screen and (max-width:520px) {
      .outer { padding:12px 8px !important }
      .gutter { padding-left:20px !important; padding-right:20px !important }
      .main { padding-top:25px !important; padding-bottom:24px !important }
      .mast { height:76px !important; padding-right:0 !important }
      .heading { font-size:23px !important; line-height:32px !important }
      .button { width:100% !important }
      .cta { display:block !important; padding-left:8px !important; padding-right:8px !important }
      .details { padding:17px !important }
    }
    @media (prefers-color-scheme: dark) {
      .canvas { background-color:#111922 !important }
      .paper { background-color:#1a2531 !important }
      .ink { color:#edf3fa !important }
      .body { color:#d5e1ee !important }
      .muted { color:#b6c7da !important }
      .details { background-color:#233547 !important }
      .button-bg,.cta { background-color:#d7e8fb !important; color:#101c29 !important }
      .link,.accent { color:#a5ceff !important }
      .rule { border-color:#36495c !important }
    }
  </style>
</head>
<body class="canvas" style="margin:0;padding:0;background-color:#edf2f8;-webkit-text-size-adjust:100%">
<div aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${escape(preview)}${"&zwnj;&nbsp;".repeat(45)}</div>
<table ${full} class="canvas" bgcolor="#edf2f8" style="width:100%;table-layout:fixed;background-color:#edf2f8"><tr><td class="outer" align="center" style="padding:28px 12px">
<!--[if mso]><table ${table} width="600"><tr><td><![endif]-->
<table ${full} class="paper" bgcolor="#ffffff" style="width:100%;max-width:600px;table-layout:fixed;background-color:#ffffff;border-radius:18px;font-family:${font}">
  <tr><td class="gutter mast" height="96" bgcolor="#0c1624" style="height:96px;vertical-align:middle;padding-left:36px;background-color:#0c1624;border-radius:18px 18px 0 0">
    <table ${full} style="width:100%"><tr>
      <td width="44" valign="middle" style="width:44px;vertical-align:middle"><img src="cid:mark@unda.pro" alt="" width="34" height="34" style="display:block;border:0;width:34px;height:34px"></td>
      <td valign="middle" style="vertical-align:middle;font:bold 28px/34px Arial,sans-serif;letter-spacing:-1px;color:#ffffff">UNDA</td>
      <td width="55%" valign="middle" align="right" style="width:55%;vertical-align:middle;font-size:0;line-height:0"><img src="cid:wave@unda.pro" alt="" width="290" style="display:block;margin-left:auto;width:100%;max-width:290px;height:auto;border:0;border-radius:0 18px 0 0"></td>
    </tr></table>
  </td></tr>
  <tr><td class="gutter main" align="left" style="padding:32px 36px 28px;font-family:${font};overflow-wrap:anywhere">
    <h1 class="ink heading" style="margin:0;color:#152538;font-size:27px;line-height:38px;letter-spacing:-.5px;font-weight:700">${escape(title)}</h1>
    <p class="body" style="margin:12px 0 22px;color:#34475b;font-size:16px;line-height:27px">${escape(intro)}</p>
    <table ${table} class="button"><tr><td class="button-bg" bgcolor="#162639" align="center" style="background-color:#162639;border-radius:26px;mso-padding-alt:14px 24px">
      <a class="cta" href="${href}" style="display:inline-block;border-radius:26px;padding:14px 24px;color:#ffffff;background-color:#162639;text-decoration:none;font-family:${font};font-size:16px;line-height:23px;font-weight:700">${escape(action)}</a>
    </td></tr></table>
    ${validity ? `<p class="muted" style="margin:11px 0 0;font-size:14px;line-height:22px;color:#536679">${escape(validity)}</p>` : ""}
    <table ${full} style="width:100%"><tr><td height="24" style="height:24px;line-height:0;font-size:0">&nbsp;</td></tr>
      <tr><td class="details" bgcolor="#f0f5fb" style="padding:19px 21px;background-color:#f0f5fb;border-radius:12px;font-family:${font}">
        <h2 class="accent" style="margin:0;color:#204e83;font-size:16px;line-height:24px;font-weight:bold">${escape(detailTitle)}</h2>
        ${details.map((line) => `<p class="body" style="margin:7px 0 0;color:#34475b;font-size:15px;line-height:25px">${escape(line)}</p>`).join("")}
      </td></tr>
    </table>
    <p class="muted" style="margin:18px 0 0;color:#536679;font-size:14px;line-height:23px">${escape(notice)}</p>
  </td></tr>
  <tr><td class="rule gutter" align="left" style="border-top:1px solid #dae1ea;padding:18px 36px 22px;font-family:${font}">
    <p class="muted" style="margin:0;font-size:14px;line-height:23px;color:#536679">დახმარება გჭირდება? <a class="link" href="mailto:${contact}" style="color:#275c9d;text-decoration:underline">${contact}</a></p>
    <p class="muted" style="margin:5px 0 0;font-size:13px;line-height:21px;color:#536679">თუ ღილაკი არ მუშაობს, დააკოპირე <a class="link" href="${href}" style="color:#275c9d;text-decoration:underline">ეს ბმული</a> და გახსენი ბრაუზერში.</p>
  </td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`
  return { to, subject, text, html }
}
