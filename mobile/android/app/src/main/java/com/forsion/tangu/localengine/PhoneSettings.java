package com.forsion.tangu.localengine;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.regex.Pattern;

final class PhoneSettings {
    private static final Pattern ON = Pattern.compile("[ \\r\\n\\t]*\\{[ \\r\\n\\t]*\"humanSync\"[ \\r\\n\\t]*:[ \\r\\n\\t]*true[ \\r\\n\\t]*\\}[ \\r\\n\\t]*");
    private PhoneSettings() {}

    static File file(File accounts, String account) {
        return new File(new File(accounts, account), "phone-settings.json");
    }

    static boolean humanSync(File file) {
        try {
            Path path = file.toPath();
            BasicFileAttributes attrs;
            try {
                attrs = Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            } catch (NoSuchFileException missing) {
                // A missing leaf or account directory is normal. A link in either parent is an invalid record.
                return safeDirectory(path.getParent()) && safeDirectory(path.getParent().getParent());
            }
            if (!safeDirectory(path.getParent()) || !safeDirectory(path.getParent().getParent())
                    || !attrs.isRegularFile() || attrs.size() > 4096) return false;
            try (FileChannel channel = FileChannel.open(path, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)) {
                ByteBuffer data = ByteBuffer.allocate(4097);
                while (data.hasRemaining() && channel.read(data) > 0) { /* bounded */ }
                if (data.position() > 4096) return false;
                data.flip();
                return ON.matcher(StandardCharsets.UTF_8.decode(data)).matches();
            }
        } catch (IOException | RuntimeException unreadable) {
            return false;
        }
    }

    private static boolean safeDirectory(Path dir) throws IOException {
        try {
            return Files.readAttributes(dir, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS).isDirectory();
        } catch (NoSuchFileException missing) {
            return true;
        }
    }

    static void setHumanSync(File file, boolean on) throws IOException {
        Path target = file.toPath();
        Path account = target.getParent();
        if (!safeDirectory(account.getParent()) || !safeDirectory(account)) throw new IOException("Invalid phone settings directory");
        Files.createDirectories(account);
        Path temp = Files.createTempFile(account, "phone-settings-", ".tmp");
        try {
            try (FileChannel channel = FileChannel.open(temp, StandardOpenOption.WRITE)) {
                ByteBuffer data = StandardCharsets.UTF_8.encode("{\"humanSync\":" + on + "}");
                while (data.hasRemaining()) channel.write(data);
                channel.force(true);
            }
            Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            try { Files.deleteIfExists(temp); } catch (IOException cleanup) { e.addSuppressed(cleanup); }
            throw e;
        }
    }
}
