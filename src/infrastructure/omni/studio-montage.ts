import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import sharp from "sharp"
import { isClipSeconds } from "../../blueprints/social/reels/duration"
import { studioFilmSeconds, validTitleTimes, type MovieClip, type TitleTime } from "../../blueprints/social/weekly-planning/movie-timing"
import { inspectNormalizedVideo, inspectOmniVideo } from "./mp4"

// Keep approved lettering out of the generative model. Rasterize escaped text
// locally, clear of the vertical player's controls. No prose goes to a shell.
async function titleCard(label:string) {
  const escaped=label.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  const {data,info}=await sharp({text:{
    text:'<span foreground="#ffffff">'+escaped+'</span>', font:"DejaVu Sans Bold 34",
    rgba:true, width:540, align:"centre", wrap:"word-char", spacing:5,
  }}).png().toBuffer({resolveWithObject:true})
  if (info.height>560 || info.width>590) throw Error("MOVIE_TITLE_SIZE")
  return sharp({create:{width:info.width+48,height:info.height+36,channels:4,background:{r:12,g:19,b:22,alpha:0.84}}})
    .composite([{input:data,gravity:"centre"}]).png().toBuffer()
}

const command=promisify(execFile)
type TitleTimes=readonly TitleTime[]
type Source={seconds:number;audio:boolean}
type Cut={append:(video:Buffer,segment:MovieClip)=>Promise<void>}

// Spool each validated shot privately. Memory stays bounded even when the
// edit consists of many clips. Only the final master is published to storage.
export async function assembleMovie(titles:string[], produce:(cut:Cut)=>Promise<void>, titleTimes?:TitleTimes) {
  const cwd=await mkdtemp(join(tmpdir(),"unda-order-"))
  try {
    const save=(name:string,data:Buffer)=>writeFile(join(cwd,name),data,{flag:"wx",mode:0o600})
    if (titles.length>6) throw Error("MOVIE_TITLE_COUNT")
    for (const [i,label] of titles.entries()) await save("title"+i+".png",await titleCard(label))
    const clips:Source[]=[]
    let total=0
    await produce({async append(video,{seconds,speech,soundCue}) {
      if (!isClipSeconds(seconds) || total+seconds>studioFilmSeconds || video.length>48*1024*1024)
        throw Error("MOVIE_CLIP_INVALID")
      const info=inspectOmniVideo(video,seconds)
      // The track is necessary for a cue or line. Its contents and timing still need a listen.
      if ((speech || soundCue) && !info.audio) throw Error("MOVIE_ORDER_AUDIO")
      await save("clip"+clips.length+".mp4",video)
      // Discard unsolicited audio only when the approved edit explicitly calls for silence.
      const silent=!speech && soundCue===""
      clips.push({seconds,audio:info.audio && !silent})
      total+=seconds
    }})
    if (!clips.length) throw Error("MOVIE_CLIP_MISSING")
    if (!validTitleTimes(titleTimes,titles.length,total)) throw Error("MOVIE_TITLE_TIMING")
    const audio=clips.some(c=>c.audio)
    // Decode even a single untitled clip. Container metadata alone is not a
    // playable master and must never settle the studio's reservation.
    await edit(cwd,clips,titles.length,total,audio,titleTimes)
    const content=await readFile(join(cwd,"out.mp4"))
    const info=inspectNormalizedVideo(content)
    if (Math.abs(info.seconds-total)>0.05 || info.audio!==audio) throw Error("MOVIE_ORDER_TIMELINE")
    return {content,info}
  } finally { await rm(cwd,{recursive:true,force:true}) }
}

async function edit(cwd:string,clips:Source[],cards:number,total:number,audio:boolean,titleTimes?:TitleTimes) {
  const args=["-nostdin","-v","error","-xerror","-max_alloc","67108864"]
  const filters:string[]=[]
  let inputs=""
  for (const [i,{seconds,audio:hasAudio}] of clips.entries()) {
    args.push("-max_pixels","9437184","-protocol_whitelist","file","-format_whitelist","mov","-f","mov",
      "-enable_drefs","0","-use_absolute_path","0","-ignore_chapters","1","-codec_whitelist","h264,hevc,aac",
      "-max_streams","8","-threads","1","-i","clip"+i+".mp4")
    // Respect each approved cut even if the container is a few frames off.
    filters.push(`[${i}:v:0]setpts=PTS-STARTPTS,fps=30,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.55,trim=duration=${seconds}[v${i}]`)
    inputs+="[v"+i+"]"
    if (audio) {
      // Silent clips keep their place on the audio timeline. The very short
      // fades avoid clicks at hard cuts without overlapping spoken words.
      const sound=hasAudio
        ? `[${i}:a:0]asetpts=PTS-STARTPTS,aformat=sample_rates=48000:sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${seconds},afade=t=in:d=0.01,afade=t=out:st=${seconds-0.01}:d=0.01`
        : `anullsrc=r=48000:cl=stereo:d=${seconds}`
      filters.push(sound+"[a"+i+"]")
      inputs+="[a"+i+"]"
    }
  }
  filters.push(inputs+"concat=n="+clips.length+":v=1:a="+(audio?"1[p0][sound]":"0[p0]"))
  for(let i=0;i<cards;i++){
    args.push("-protocol_whitelist","file","-threads","1","-i","title"+i+".png")
    const start=(titleTimes?.[i]?.start??(i*total/cards+0.10)).toFixed(3)
    const end=(titleTimes?.[i]?.end??((i+1)*total/cards-0.10)).toFixed(3)
    filters.push(`[p${i}][${clips.length+i}:v]overlay=(W-w)/2-16:H-h-285:enable='gte(t,${start})*lt(t,${end})'[p${i+1}]`)
  }
  args.push("-filter_complex_threads","1","-filter_complex",filters.join(";"),"-map","[p"+cards+"]")
  if(audio) args.push("-map","[sound]","-c:a","aac","-b:a","160k")
  args.push("-map_metadata","-1","-map_chapters","-1","-threads","2","-c:v","libx264","-preset","fast","-crf","18",
    "-maxrate","5M","-bufsize","6M","-pix_fmt","yuv420p","-movflags","+faststart","-t",String(total),"out.mp4")
  await command("/usr/bin/prlimit",["--cpu=120","--as=1610612736","--nofile=48","--core=0","--fsize=50331648",
    "--","/usr/bin/ffmpeg",...args],{cwd,env:{MALLOC_ARENA_MAX:"2",NODE_ENV:"production",LC_ALL:"C",OPENBLAS_NUM_THREADS:"1"},timeout:150_000,killSignal:"SIGKILL",maxBuffer:65536})
}
