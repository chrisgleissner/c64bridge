/**
 * Keeps VICE from drawing its window again at each stop, and returns what puts the setting back. The window is drawn for
 * every stop by default (RefreshOnBreak), which takes three to four times as long as the emulation of the frame. The
 * picture that Display Get returns does not come from the window.
 */
export async function withoutRedraw(monitor: { resourceGet(name: string): Promise<{ readonly value: unknown }>; resourceSet(name: string, value: number): Promise<void> }): Promise<() => Promise<void>> {
  const name = "RefreshOnBreak";
  try {
    if (Number((await monitor.resourceGet(name)).value) !== 1) return async () => {};
    await monitor.resourceSet(name, 0);
    return () => monitor.resourceSet(name, 1);
  } catch {
    return async () => {}; // a VICE without the resource
  }
}
