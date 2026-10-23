package eu.threedns.meshtube

import android.app.Application
import android.content.res.Configuration
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import eu.threedns.meshtube.util.Strings

class MeshTubeApp : Application(), SingletonImageLoader.Factory {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        Strings.init(this)
        container = AppContainer(this)
        container.push.start()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        Strings.onConfigurationChanged()
    }

    /** Bilder über denselben HTTP-Client (Bearer nur an die eigene Instanz, z. B. für private Vorschaubilder). */
    override fun newImageLoader(context: PlatformContext): ImageLoader = ImageLoader.Builder(context)
        .components { add(OkHttpNetworkFetcherFactory(callFactory = { container.http })) }
        .crossfade(true)
        .build()
}
