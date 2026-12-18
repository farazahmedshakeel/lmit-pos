import com.zatca.sdk.util.Utils;
import com.zatca.sdk.util.EcryptionUtils;
import java.nio.file.*;
import java.util.Base64;

public class SpProbe {
  public static void main(String[] a) throws Exception {
    String xml = new String(Files.readAllBytes(Paths.get(a[0])), "UTF-8");
    String xp = "/Invoice/ext:UBLExtensions/ext:UBLExtension/ext:ExtensionContent/sig:UBLDocumentSignatures/sac:SignatureInformation/ds:Signature/ds:Object/xades:QualifyingProperties/xades:SignedProperties";
    String sp = Utils.getNodeXmlValue(xml, xp);
    System.out.println("=== SP asXML ===");
    System.out.println(sp);
    String h = EcryptionUtils.hashString(sp);
    System.out.println("=== hashString (hex?) ===");
    System.out.println(h);
    System.out.println("=== b64(hex) ===");
    System.out.println(Base64.getEncoder().encodeToString(h.getBytes("UTF-8")));
  }
}
