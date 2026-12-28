import { renewalText, videoCost, type VideoOverview, type VideoTask } from "../application/weekly-video"
import { VIDEO_10S_CREDITS } from "../application/subscriptions/catalog.mjs"

const needsPhotos = (task: VideoTask) =>
  (task.state==="pending" || task.state==="waiting") && !task.referenceCount

function progress(task: VideoTask) {
  if (task.state==="expired") return "დაგეგმილი თარიღი გავიდა. კრედიტები არ ჩამოგეჭრათ. "+task.fallback
  if (needsPhotos(task)) return "აირჩიეთ 1–3 ფოტო და დაადასტურეთ ვიდეოს შექმნა. მანამდე კრედიტები არ დაიჯავშნება."
  if (task.state==="waiting") {
    const renewal=task.renewalAt
    const inTime=!!renewal && Date.parse(renewal) < Date.parse(task.date+"T23:59:59.999+04:00")
    return (inTime && task.confirmed ? "ვიდეო ბალანსის განახლებას ელოდება. " : "ვიდეოსთვის ჯერ არ გვაქვს საკმარისი კრედიტები. ")+
      renewalText(renewal,task.confirmed)+(inTime && task.confirmed ? "" : " "+task.fallback)
  }
  if (task.stage==="ready") return "ვიდეო მზადაა."
  if (task.stage==="unknown" || task.stage==="failed") return "ვიდეო ვერ მომზადდა. კრედიტები არ ჩამოგეჭრათ."
  if (task.stage==="rendering" || task.stage==="render") return "ვიდეო მზადდება."
  if (task.stage==="queued" || task.stage==="directing") return "რეჟისორი სცენარზე მუშაობს."
  return "წარმოების რიგშია. არჩეულია "+task.referenceCount+" ფოტო."
}

export function WeeklyVideoStatus({motion,count,brand,approved}:{
  motion?:VideoOverview | undefined; count:number; brand:string; approved:boolean
}) {
  if (!motion || (!motion.production.videoPaused && !count && !motion.tasks.length && !motion.production.deferred?.length)) return null
  const { production:cap, tasks }=motion
  const price=videoCost(count), balance=cap.availableCredits
  return <section className="wk-sub wp-notice" aria-label="ვიდეოების წარმოება">
    <h3>ვიდეოების წარმოება</h3>
    {!approved && count>0 && <>
      <p>გეგმაშია {count} ვიდეო. გეგმის დამტკიცების შემდეგ თითოეული ვიდეოსთვის აირჩიეთ 1–3 ფოტო და დაადასტურეთ მისი შექმნა. თითოეული 10-წამიანი ვიდეო ღირს {VIDEO_10S_CREDITS} კრედიტი. სულ დაიხარჯება მაქსიმუმ {price} კრედიტი.</p>
      <p>კრედიტები წარმოების დაწყებისას დაიჯავშნება და მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ. გამოქვეყნებას ცალკე თანხმობა სჭირდება.</p>
    </>}
    {balance!==null&&<p>ხელმისაწვდომია {balance} კრედიტი ყველა ბრენდისთვის.</p>}
    {!!cap.illustrationReserve&&<p>ილუსტრაციებისთვის და ვიდეოების შესაძლო ჩანაცვლებისთვის საჭიროა {cap.illustrationReserve} კრედიტი. ეს თანხა ბალანსიდან არ ჩამოიჭრება.
      {cap.forecastFromPlan&&" ისტორიის გარეშე დარჩენილი დღეები მიმდინარე გეგმით შევაფასეთ."}</p>}
    {cap.videoPaused&&<p role="status">ამ კვირაში ვიდეოს შექმნა დროებით შეჩერებულია, რომ ილუსტრაციებისთვის კრედიტები დაგვრჩეს. {renewalText(cap.renewalAt,cap.renewalConfirmed)} სურვილის შემთხვევაში შეგიძლიათ შეავსოთ ბალანსი.</p>}
    {!approved && balance!==null && price>0 && price+(cap.illustrationReserve??0)>balance &&
      <p>ამ გეგმისთვის გვაკლია {price+(cap.illustrationReserve??0)-balance} კრედიტი. {renewalText(cap.renewalAt,cap.renewalConfirmed)} ბალანსის შევსებამდე გადაიდება მხოლოდ ის ვიდეოები, რომლებისთვისაც კრედიტები არ გვეყოფა.</p>}
    {tasks.some(needsPhotos)&&<p><a href="/cabinet?tab=content#reel-director">ფოტოების არჩევა ვიდეოების რეჟისორთან →</a> შეამოწმეთ, რომ არჩეულია ამ გეგმის ბრენდი.</p>}
    {tasks.some(t=>t.state==="waiting"&&t.referenceCount>0)&&<p>თუ ბალანსი პოსტისთვის დანიშნული დღის ბოლომდე შეივსება, დადასტურებული ფოტოებით ვიდეოს მომზადება ავტომატურად გაგრძელდება. ვადაგასულ ვიდეოზე კრედიტები აღარ დაიხარჯება.</p>}
    {!!cap.deferred?.length&&<details>
      <summary>წინა კვირიდან გადასახედი იდეები · {cap.deferred.length}</summary>
      <p>გადადებული იდეებიდან ამ კვირისთვის ისევ აქტუალური შეგვიძლია ავარჩიოთ.</p>
      {cap.deferred.map((idea,i)=><p key={i}><strong>{idea.title}</strong> · {idea.goal}</p>)}
    </details>}
    {tasks.length>0&&<details open={tasks.some(t=>needsPhotos(t)||t.state==="waiting"||t.state==="expired"||t.stage==="failed"||t.stage==="unknown")}>
      <summary>დამტკიცებული ვიდეოები · {tasks.length}</summary>
      {tasks.map((task,i)=><div key={task.job??i}>
        <p><strong>{task.title}</strong> · {progress(task)}</p>
        {task.stage==="ready"&&task.job&&<video aria-label={task.title} preload="none" controls playsInline
          style={{width:"100%",maxWidth:280,maxHeight:480}} src={"/cabinet/brand?reel=video&brand="+encodeURIComponent(brand)+"&id="+encodeURIComponent(task.job)}/>}
      </div>)}
    </details>}
  </section>
}
