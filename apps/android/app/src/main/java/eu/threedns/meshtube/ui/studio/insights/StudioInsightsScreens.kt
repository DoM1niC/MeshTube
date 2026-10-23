package eu.threedns.meshtube.ui.studio.insights

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics

/*
 * Einstiege des Studio-Bereichs „Auswertung“ (feste Signaturen, MainActivity ruft sie auf). Die Bildschirme selbst
 * stehen in ChannelAnalyticsScreen.kt, VideoAnalyticsScreen.kt und StudioCommentsScreen.kt.
 */

/** Kanalstatistik; [StudioAnalytics.channelId] wählt den Kanal vor (null bzw. fremd = erster eigener Kanal). */
@Composable
fun StudioAnalyticsScreen(route: StudioAnalytics) = ChannelAnalyticsScreenImpl(route)

/** Statistik eines Videos. */
@Composable
fun StudioVideoAnalyticsScreen(route: StudioVideoAnalytics) = VideoAnalyticsScreenImpl(route)

/**
 * Kommentare zu den eigenen Videos. [StudioComments.channelId] wirkt (noch) nicht: `GET /studio/comments` kennt keinen
 * Kanal-Filter, und die Einträge nennen ihren Kanal nicht – ein Filter in der App müsste alle Seiten laden.
 */
@Composable
fun StudioCommentsScreen(route: StudioComments) = StudioCommentsScreenImpl(route)
