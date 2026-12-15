  it('older backend without live_tasks_list: no ledger error, jobs fallback stays available (hasLedger false)', async () => {
    liveList = () => {
      throw new Error('Command live_tasks_list not found');
    };
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    // A later event proves the initial load finished (initialLoaded) and is applied.
    await vi.waitFor(() => expect(eventHandler).not.toBeNull());
    fire(rec({ id: 't1', status: 'running', updatedAtMs: 500 }));
    await vi.waitFor(() => expect(result.current.tasks).toHaveLength(1));
    expect(result.current.error).toBeNull();
    expect(result.current.hasLedger).toBe(false);
  });

  it('unrelated initial-list errors are preserved, not swallowed as missing command', async () => {
    liveList = () => {
      throw new Error('database is locked');
    };
    const { useLiveTasks } = await load();
    const { result } = renderHook(useLiveTasks);
    await flush();

    await vi.waitFor(() => expect(result.current.error).toContain('database is locked'));
    expect(result.current.hasLedger).toBe(false);
    expect(result.current.tasks).toEqual([]);
  });
