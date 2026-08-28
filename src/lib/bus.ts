type Listener = (payload: string) => void;

/** Tiny in-process pub/sub used to push mission updates to SSE clients. */
class Bus {
  private readonly topics = new Map<string, Set<Listener>>();

  subscribe(topic: string, fn: Listener): () => void {
    const set = this.topics.get(topic) ?? new Set<Listener>();
    set.add(fn);
    this.topics.set(topic, set);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.topics.delete(topic);
    };
  }

  publish(topic: string, payload: string) {
    for (const fn of this.topics.get(topic) ?? []) {
      try {
        fn(payload);
      } catch {
        /* a dead client must never break the orchestrator */
      }
    }
  }
}

const g = globalThis as unknown as { __hermesBus?: Bus };
export const bus: Bus = (g.__hermesBus ??= new Bus());
export const missionTopic = (id: string) => `mission:${id}`;
