import type { Database } from 'bun:sqlite'
import type { Manage, Match, Owner, Search, Track, TrackCommand } from '../domain'
import { handle } from './api'
import { Engine } from './engine'
import { manage } from './manage'
import { migrate } from './store'

export class Monitor {
  private engine: Engine
  constructor(private db: Database, search: Search, notify: (owner: Owner, track: Track, cards: Match[]) => Promise<number | undefined>, private pro: (userId: number) => boolean) {
    migrate(db)
    this.engine = new Engine(db, search, notify, pro)
  }
  manage(owner: Owner, cmd: TrackCommand): ReturnType<Manage> { return manage(this.db, owner, cmd, this.pro) }
  tick(): Promise<void> { return this.engine.tick() }
  scan(): Promise<void> { return this.engine.scan() }
  handle(req: Request): Promise<Response> { return handle(this.db, this.engine, req) }
}
