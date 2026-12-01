declare global {
  interface Liveblocks {
    UserMeta: {
      id: string
      info: {
        name: string
        avatar?: string
      }
    }
    // Broadcast when someone starts a run so everyone in the room can watch it.
    RoomEvent: {
      type: "run-started"
      runId: string
      publicAccessToken: string
    }
  }
}

export {}
