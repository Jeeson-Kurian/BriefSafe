package expo.modules.briefsafenano

import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.prompt.Generation
import com.google.mlkit.genai.prompt.GenerativeModel
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Gemini Nano on the phone, through Android AICore (ML Kit GenAI Prompt API).
 * Prompts and answers never leave the device. On phones without AICore the
 * status is UNAVAILABLE and the app works as before.
 */
class BriefsafeNanoModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private var client: GenerativeModel? = null

  private fun model(): GenerativeModel = client ?: Generation.getClient().also { client = it }

  override fun definition() = ModuleDefinition {
    Name("BriefsafeNano")

    /** 0 = unavailable, 1 = downloadable, 2 = downloading, 3 = available (FeatureStatus). */
    AsyncFunction("status") { promise: Promise ->
      scope.launch {
        try {
          promise.resolve(model().checkStatus())
        } catch (e: Throwable) {
          // No AICore, an unlocked bootloader or an unsupported phone: report it, never crash.
          promise.resolve(FeatureStatus.UNAVAILABLE)
        }
      }
    }

    /** Downloads Gemini Nano through AICore and resolves with the new status. */
    AsyncFunction("download") { promise: Promise ->
      scope.launch {
        try {
          var failure: String? = null
          model().download().collect { status ->
            if (status is DownloadStatus.DownloadFailed) failure = status.e.message ?: "Download failed."
          }
          if (failure != null) {
            promise.reject("ERR_NANO_DOWNLOAD", failure, null)
          } else {
            promise.resolve(model().checkStatus())
          }
        } catch (e: Throwable) {
          promise.reject("ERR_NANO_DOWNLOAD", e.message ?: "Download failed.", e)
        }
      }
    }

    /** Text in, text out. The prompt stays on the phone. */
    AsyncFunction("generate") { prompt: String, promise: Promise ->
      scope.launch {
        try {
          val response = model().generateContent(prompt)
          promise.resolve(response.candidates.firstOrNull()?.text ?: "")
        } catch (e: Throwable) {
          promise.reject("ERR_NANO_GENERATE", e.message ?: "Gemini Nano could not answer.", e)
        }
      }
    }

    OnDestroy {
      scope.cancel()
      client = null
    }
  }
}
