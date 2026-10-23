package eu.threedns.meshtube.data.api

import eu.threedns.meshtube.data.NetworkMonitor
import okhttp3.CacheControl
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * API-Abrufe (GET), die einen Netzwechsel oder Aussetzer überstehen:
 *  1. Scheitert ein Abruf an der Verbindung (WLAN → Mobil: die alte Verbindung ist tot), wird er EINMAL kurz danach
 *     wiederholt – meist steht das neue Netz dann schon, und der Nutzer merkt nichts.
 *  2. Geht es auch dann nicht (oder ist das Gerät offline), kommt die zuletzt geladene Antwort aus dem
 *     HTTP-Zwischenspeicher (höchstens [MAX_STALE_DAYS] alt): Startseite, Kanal, Video bleiben lesbar statt leer.
 * Der Zwischenspeicher gehört dem API-Client allein (Bilder hat Coil, Videos der Player) und wird beim Konto- oder
 * Instanzwechsel geleert – sonst sähe ein anderes Konto offline die Antworten des vorigen (AppContainer).
 */
class OfflineCacheInterceptor(private val network: NetworkMonitor) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.method != "GET") return chain.proceed(request)
        if (!network.online) cached(chain, request)?.let { return it }
        val failure = try {
            return chain.proceed(request)
        } catch (e: IOException) {
            if (chain.call().isCanceled()) throw e
            e
        }
        if (network.online) {
            try {
                Thread.sleep(RETRY_DELAY_MS)
                return chain.proceed(request)
            } catch (e: IOException) {
                if (chain.call().isCanceled()) throw e
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
        return cached(chain, request) ?: throw failure
    }

    /** Antwort nur aus dem Zwischenspeicher, auch abgelaufen; null, wenn keine da ist (OkHttp meldet dann 504). */
    private fun cached(chain: Interceptor.Chain, request: Request): Response? {
        val response = try {
            chain.proceed(request.newBuilder().cacheControl(OFFLINE).build())
        } catch (_: IOException) {
            return null
        }
        if (response.code == UNSATISFIABLE) {
            response.close()
            return null
        }
        return response
    }

    private companion object {
        const val RETRY_DELAY_MS = 600L
        const val MAX_STALE_DAYS = 14
        const val UNSATISFIABLE = 504
        val OFFLINE: CacheControl = CacheControl.Builder().onlyIfCached().maxStale(MAX_STALE_DAYS, TimeUnit.DAYS).build()
    }
}
