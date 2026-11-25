package remix.myplayer.karaoke

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KaraokeNoteScoreTest {
    private fun score() = KaraokeNoteScore(List(40) { it / 20.0 to 440.0 }, listOf(0.0, 1.0))

    @Test fun sameNoteInAnotherOctaveScoresFullPoints() {
        val scoring = score()
        repeat(40) { scoring.capture(it / 20.0, 220.0) }
        assertEquals(KaraokeNoteScore.Result(10000, 40, 40, 40), scoring.result())
    }

    @Test fun endingAfterOneLineDoesNotAwardTheOtherLine() {
        val scoring = score()
        repeat(20) { scoring.capture(it / 20.0, 440.0) }
        assertEquals(KaraokeNoteScore.Result(5000, 20, 40, 20), scoring.result())
    }

    @Test fun oneMissPerTwentySlotsStillQualifiesForLineBonus() {
        val scoring = score()
        repeat(40) { scoring.capture(it / 20.0, if (it == 0) 0.0 else 440.0) }
        assertEquals(KaraokeNoteScore.Result(9775, 39, 40, 40), scoring.result())
    }

    @Test fun silenceAndWrongSemitoneEarnNoPoints() {
        val scoring = score()
        assertNull(scoring.result())
        repeat(40) { scoring.capture(it / 20.0, if (it % 2 == 0) 0.0 else 466.16) }
        assertEquals(KaraokeNoteScore.Result(0, 0, 40, 40), scoring.result())
    }
}
