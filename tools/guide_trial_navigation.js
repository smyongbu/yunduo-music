  // 单屏试玩的快捷入口。仅在说明页里注入，不影响安卓或独立的试玩页。
  const trialDestinations = new Set(['library', 'music', 'karaoke', 'recordings']);
  function currentTrialPage() {
    if (sheet.open && ['我的录音','录音详情','已完成作品','本曲录音'].includes(sheet.dataset.title)) return 'recordings';
    if (!$('#homePage').hidden) return 'karaoke';
    if (!$('#musicPage').hidden) return 'music';
    return 'library';
  }

  window.yunduoTrial = {
    currentPage: currentTrialPage,
    pausePlayback: () => fileAudio.pause(),
    async openPage(destination) {
      if (!trialDestinations.has(destination)) return false;
      await browserLibraryReady;
      if (stageRecording && destination !== 'karaoke') await practice?.toggle();
      document.getElementById('trialHelp')?.close();
      closeLibraryDrawer();
      if (sheet.open) sheet.close();

      if (destination === 'recordings') {
        navigate('library');
        await recordingsSheet();
      } else if (destination === 'library') {
        navigate('library');
      } else {
        const karaoke = destination === 'karaoke';
        if (listenOnly === karaoke) setKaraokeMode(karaoke);
        const current = findPlayerTrack(activeId);
        const candidates = tracks.filter(song => isInLibrary(song) && (!karaoke || hasPlayableAccompaniment(song)));
        const sample = candidates.find(song => song.id === 'trial-0') ?? candidates[0];
        const song = current && isInLibrary(current) && (!karaoke || hasPlayableAccompaniment(current))
          ? current : sample;
        if (song && (activeId !== song.id || Boolean(fileAudio._sourceSongId) !== karaoke || !fileAudio.src)) {
          await browserRequest(karaoke ? 'separationPlay' : 'play', { id: song.id, autoplay: false });
          browserState();
        }
        navigate(karaoke ? 'home' : 'music');
      }
      return true;
    }
  };
