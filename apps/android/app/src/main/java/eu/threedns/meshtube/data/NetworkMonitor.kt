package eu.threedns.meshtube.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.util.Log
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Netzstand der ganzen App über das STANDARDNETZ des Systems: online ja/nein und getaktet (Mobilfunk) ja/nein, dazu
 * ein Ereignis bei jedem Wechsel des Netzes (WLAN ↔ Mobilfunk, anderes WLAN).
 *
 * Warum das zählt: Nach einem Wechsel sind die offenen Verbindungen des alten Netzes tot, liegen aber noch im Pool von
 * OkHttp – die nächsten Anfragen liefen in Zeitüberschreitungen (siehe AppContainer). Der Player muss seine
 * Qualitätsgrenze (WLAN/Mobil) nachziehen und nach einem Aussetzer von selbst weitermachen (PlayerManager), und
 * Fehlerseiten laden neu, sobald das Netz zurück ist (ErrorBox).
 *
 * „Online“ heißt: Es gibt ein Standardnetz mit INTERNET-Fähigkeit – bewusst ohne VALIDATED, denn eine Instanz im
 * Heimnetz ohne Internet (Router ohne Uplink, Captive-Portal-Erkennung schlägt fehl) ist trotzdem erreichbar.
 */
class NetworkMonitor(context: Context) {
    data class State(val online: Boolean, val metered: Boolean)

    private val cm = context.getSystemService(ConnectivityManager::class.java)

    private val _state = MutableStateFlow(initial())
    val state: StateFlow<State> = _state.asStateFlow()

    private val _changes = MutableSharedFlow<Unit>(extraBufferCapacity = 4)

    /** Das Standardnetz ist ein anderes geworden (oder nach einem Ausfall wieder da). */
    val changes: SharedFlow<Unit> = _changes.asSharedFlow()

    val online: Boolean get() = _state.value.online

    /** Für Code, der nicht sammeln kann (OkHttp-Interceptor auf einem Netz-Thread). */
    @Volatile
    private var current: Network? = null

    init {
        runCatching {
            cm?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    val changed = current != network
                    current = network
                    if (changed) {
                        Log.i(TAG, "Standardnetz gewechselt")
                        _changes.tryEmit(Unit)
                    }
                }

                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                    current = network
                    _state.value = State(online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET), metered = metered(caps))
                }

                override fun onLost(network: Network) {
                    // Beim Wechsel kommt das Ende des ALTEN Netzes mitunter erst nach dem neuen – dann nicht offline.
                    if (current != network) return
                    current = null
                    _state.value = _state.value.copy(online = false)
                }
            })
        }.onFailure { Log.w(TAG, "Netzüberwachung nicht verfügbar: ${it.message}") }
    }

    private fun initial(): State {
        val caps = cm?.activeNetwork?.let { cm.getNetworkCapabilities(it) } ?: return State(online = cm == null, metered = false)
        return State(online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET), metered = metered(caps))
    }

    private fun metered(caps: NetworkCapabilities): Boolean {
        if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) return false
        // Vorübergehend ungetaktet (z. B. Datenpaket „unbegrenzt“ für eine Weile) zählt wie WLAN.
        return !(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED))
    }

    private companion object {
        const val TAG = "MeshTube"
    }
}
