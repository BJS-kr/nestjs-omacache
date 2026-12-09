// The code of the README's "Usage" section, kept here so that it is compiled
// with the library.
import { Body, Controller, Get, Injectable, Module, Param, Post, Put, Query } from "@nestjs/common";
import { Cache, CacheModule, HOUR, MINUTE } from "../lib";

const cache = Cache();

export const Temporal = cache.temporal({ ttl: 10 * MINUTE });
export const Persistent = cache.persistent({ required: true });
export const Bust = cache.bust();

@Injectable()
export class Db {
  async loadConfig() {
    return { theme: "light" };
  }
  async loadBanner() {
    return "hello";
  }
  async findUser(id: string, q1: string, q2: string) {
    return { id, q1, q2 };
  }
  async renameUser(_id: string, _name: string) {}
}

@Injectable()
export class ConfigService {
  constructor(private readonly db: Db) {}

  // The application does not start until this is filled.
  @Persistent({ key: "config", refreshInterval: 3 * HOUR })
  async config() {
    return this.db.loadConfig();
  }

  // Overrides the default: filled in the background at startup.
  @Persistent({ key: "banner", required: false })
  async banner() {
    return this.db.loadBanner();
  }
}

@Controller()
export class UserController {
  constructor(private readonly db: Db) {}

  // One entry per distinct combination of id and q2. q1 does not take part.
  @Get("/users/:id")
  @Temporal({ key: "user", paramIndex: [0, 2] })
  async user(@Param("id") id: string, @Query("q1") q1: string, @Query("q2") q2: string) {
    return this.db.findUser(id, q1, q2);
  }

  // Busts every entry of the key: the entries depend on q2 as well as on id.
  @Put("/users/:id")
  @Bust({ key: "user", bustAllChildren: true, addition: [{ key: "banner" }] })
  async rename(@Param("id") id: string, @Body() body: { name: string }) {
    await this.db.renameUser(id, body.name);
  }

  @Post("/config/reload")
  @Bust({ key: "config" })
  async reloadConfig() {}
}

@Module({
  imports: [CacheModule],
  controllers: [UserController],
  providers: [Db, ConfigService],
})
export class AppModule {}
