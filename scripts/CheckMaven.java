import java.io.File;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipFile;
import javax.xml.XMLConstants;
import javax.xml.parsers.DocumentBuilderFactory;

// Use only JDK APIs. No Gradle or downloaded package runs on the signing runner.
class CheckMaven {
    public static void main(String[] args) throws Exception {
        var factory = DocumentBuilderFactory.newDefaultInstance();
        factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
        factory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
        for (int i = 1; i < args.length; i++) {
            String artifact = args[i], version = args[0];
            var pom = new File("unsigned/" + artifact + "-" + version + ".pom");
            var project = factory.newDocumentBuilder().parse(pom).getDocumentElement();
            if (!project.getTagName().equals("project")) throw new IllegalArgumentException("Invalid POM");
            var fields = new HashMap<String, String>();
            var children = project.getChildNodes();
            for (int j = 0; j < children.getLength(); j++) {
                var child = children.item(j);
                String name = child.getNodeName();
                if (name.matches("groupId|artifactId|version|packaging") &&
                    fields.put(name, child.getTextContent()) != null) throw new IllegalArgumentException("Duplicate " + name);
            }
            fields.putIfAbsent("packaging", "jar");
            if (!fields.equals(Map.of("groupId", "com.amplitude", "artifactId", artifact, "version", version,
                "packaging", artifact.contains("linux") ? "klib" : "jar")))
                throw new IllegalArgumentException("Unexpected POM " + pom);
        }
        for (var file : new File("unsigned").listFiles()) {
            if (!file.getName().matches(".+\\.(jar|klib)")) continue;
            try (var archive = new ZipFile(file)) {
                if (archive.size() == 0 || archive.stream().mapToLong(e -> e.getSize()).sum() > 128L * 1024 * 1024)
                    throw new IllegalArgumentException("Invalid archive " + file);
            }
        }
    }
}
