/** What `GET /next-pull` answers: which pull request to review after this session's. */
export interface NextPullResponse {
  /** Null when nothing else waits for the reader's review. */
  next: NextPull | null
  /** How many wait besides `next`. */
  more: number
  /** An agent is asked for the review when a session is made for `next`, as on the Sessions page. */
  agentReachable: boolean
}

export interface NextPull {
  owner: string
  repo: string
  number: number
  title: string
  author: string
  updatedAt: string
  session: NextPullSession | null
}

/** The reader's session on the pull request. */
export interface NextPullSession {
  id: string
  /** The reader has decided something in it. */
  started: boolean
}
