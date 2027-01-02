import type { PostChannel, PostFormat } from "./posts"

export type FeedArm = "open" | "briefed"
export type FeedStrategy = {
  audience: string
  attention: string
  promise: string
  otherChannels: string
  signal: string
  uncertainty: string
}
export type FeedIntent = { first: string; next: string }
export type FeedStory = {
  day: number // 1–14 from the local Monday. Days 8–14 are provisional.
  title: string
  format: Extract<PostFormat,"text"|"image"|"carousel"|"reel"|"video">
  caption: string
  frames: string[]
  keep: string
  sound: string | null
  needs: string
}
export type FeedSlate = { posts: FeedStory[]; whyReturn: string }
export type FeedPage = {
  channel: PostChannel
  strategy: FeedStrategy
  intent: FeedIntent
  a: FeedArm
  open: FeedSlate
  briefed: FeedSlate
  selection: FeedSlate
  director: string
}
export type FeedReport = {
  name: string; week: string; pages: FeedPage[]
  elapsedMs: number; calls: number; models: string[]; costUsd: number | null
}
