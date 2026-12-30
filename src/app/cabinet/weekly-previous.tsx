import Image from "next/image"
import { displayDate } from "../../application/dashboard/model"
import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import type { PreviousOrder } from "../../lib/brand/studio-previous"

type Post = PreviousOrder["posts"][number]

function PreviousMedia({ post }:{ post:Post }) {
  const media = post.media.filter(item =>
    /^\/cabinet\/brand\?(?:orderAsset=|visual=asset&id=|orderMovie=)[\w-]+$/.test(item.url))
  if (!media.length) return null
  return <div className="wo-media">{media.map(item => {
    const key = item.url + ":" + item.slot
    const label = post.title + " · " + (item.reference ? "ვიდეოს საწყისი კადრი"
      : item.kind === "video" ? "ვიდეო" : "სურათი " + (item.slot + 1))
    return item.kind === "video"
      ? <video key={key} controls playsInline preload="none" aria-label={label} src={item.url}/>
      : <a key={key} target="_blank" rel="noopener noreferrer" href={item.url}>
        <Image unoptimized width={480} height={480} alt={label} src={item.url}/>
        {item.reference ? <span>საწყისი კადრი</span> : media.length > 1 && <span>{item.slot + 1}</span>}
      </a>
  })}</div>
}

export function WeeklyPrevious({ order }:{ order:PreviousOrder | undefined }) {
  if (!order) return null
  return <details className="rs-check" data-previous-order={order.version}>
    <summary>წინა შეკვეთა · ვერსია {order.version} · {order.posts.length} პოსტი</summary>
    <p>ეს ვერსია მხოლოდ სანახავადაა. ახალ გეგმაში შეტანილი ცვლილებები მას არ შეეხება.</p>
    <details className="op-copy-detail">
      <summary>ჩამოიჭრა {order.spent} კრედიტი</summary>
      <table className="wo-cost">
        <thead><tr><th scope="col">მასალა</th><th scope="col">რაოდენობა</th><th scope="col">კრედიტები</th></tr></thead>
        <tbody>{order.lines.map((line,i) => <tr key={i}>
          <th scope="row">{line.label}</th><td>{line.count}</td><td>{line.credits}</td>
        </tr>)}</tbody>
        <tfoot><tr><th scope="row" colSpan={2}>სულ</th><td>{order.total}</td></tr></tfoot>
      </table>
    </details>
    {order.posts.map((post,i) => <article className="rs-draft" key={i}>
      <small><time dateTime={post.date}>{displayDate(post.date)}</time> · {post.variants.map(v => SOCIAL_CHANNEL_NAMES[v.channel]).join(", ")}</small>
      <h3>{post.title}</h3>
      <PreviousMedia post={post}/>
      {post.variants.map(v => <div key={v.channel}>
        {post.variants.length > 1 && <strong>{SOCIAL_CHANNEL_NAMES[v.channel]}</strong>}
        {v.caption && <div className="rs-copy">{v.caption}</div>}
        {!!v.frames.length && <details className="op-copy-detail">
          <summary>ბარათების ტექსტები · {v.frames.length}</summary>
          <ol>{v.frames.map((frame,j) => <li key={j}>
            {frame.heading && <strong>{frame.heading}</strong>}<p>{frame.body}</p>
          </li>)}</ol>
        </details>}
        {(v.script || !!v.onScreenText.length) && <details className="op-copy-detail">
          <summary>სცენარი და წარწერები</summary>
          {v.script && <p>{v.script}</p>}
          {!!v.onScreenText.length && <ol>{v.onScreenText.map((line,j) => <li key={j}>{line}</li>)}</ol>}
        </details>}
      </div>)}
    </article>)}
  </details>
}
