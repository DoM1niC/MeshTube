package eu.threedns.meshtube.ui.home

import androidx.annotation.StringRes
import eu.threedns.meshtube.R

/**
 * Übersetzte Namen der Standardkategorien (wie `#lib/categories.ts` im Web): Migration 0022 legt sie mit deutschen
 * Namen an. Solange ein Eintrag noch Slug UND Namen von dort trägt, gilt die Übersetzung; hat der Admin ihn umbenannt,
 * sein Name – die Kategorien gehören der Instanz.
 */
object CategoryNames {
    private class Default(val name: String, @StringRes val res: Int)

    private val DEFAULTS = mapOf(
        "musik" to Default("Musik", R.string.home_category_music),
        "gaming" to Default("Gaming", R.string.home_category_gaming),
        "film-und-animation" to Default("Film & Animation", R.string.home_category_film),
        "bildung" to Default("Bildung", R.string.home_category_education),
        "wissenschaft-und-technik" to Default("Wissenschaft & Technik", R.string.home_category_science),
        "nachrichten-und-politik" to Default("Nachrichten & Politik", R.string.home_category_news),
        "sport" to Default("Sport", R.string.home_category_sports),
        "unterhaltung" to Default("Unterhaltung", R.string.home_category_entertainment),
        "vlogs" to Default("Vlogs & Menschen", R.string.home_category_vlogs),
        "kochen" to Default("Kochen & Genuss", R.string.home_category_food),
        "reisen" to Default("Reisen & Events", R.string.home_category_travel),
        "comedy" to Default("Comedy", R.string.home_category_comedy),
    )

    /** Text-Ressource für eine unveränderte Standardkategorie, sonst null (dann gilt der Name der Instanz). */
    @StringRes
    fun resource(slug: String, name: String): Int? = DEFAULTS[slug]?.takeIf { it.name == name }?.res
}
