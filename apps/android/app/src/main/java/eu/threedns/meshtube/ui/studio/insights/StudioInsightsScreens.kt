package eu.threedns.meshtube.ui.studio.insights

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.studio.StudioPlaceholder

// PLATZHALTER des Studio-Gerüsts (Agent „Auswertung“): Signaturen bleiben, Inhalt wird ersetzt.

@Composable
fun StudioAnalyticsScreen(route: StudioAnalytics) = StudioPlaceholder(stringResource(R.string.studio_analytics))

@Composable
fun StudioVideoAnalyticsScreen(route: StudioVideoAnalytics) = StudioPlaceholder(stringResource(R.string.studio_analytics))

@Composable
fun StudioCommentsScreen(route: StudioComments) = StudioPlaceholder(stringResource(R.string.studio_comments))
