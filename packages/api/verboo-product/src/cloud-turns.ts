/** Runs one task at a time for each key. */
export class Turns<Key> {
  private readonly last = new Map<Key, Promise<unknown>>()

  /**
   * Run a task after the ones already waiting for its key, whatever became of them.
   * @param key - what must not be touched twice at once.
   * @param task - the work.
   * @returns the outcome of the task.
   */
  take<Value>(key: Key, task: () => Promise<Value>): Promise<Value> {
    const turn = this.settled(key).then(task)
    this.last.set(key, turn)
    const forget = () => { if (this.last.get(key) === turn) this.last.delete(key) }
    turn.then(forget, forget)
    return turn
  }

  /**
   * Tell whether something runs or waits for a key.
   * @param key - what would be touched.
   * @returns true until its last task ends.
   */
  busy(key: Key): boolean {
    return this.last.has(key)
  }

  /**
   * Wait until nothing runs for a key, whatever became of it.
   * @param key - what was touched.
   */
  async settled(key: Key): Promise<void> {
    await this.last.get(key)?.catch(() => undefined)
  }
}
