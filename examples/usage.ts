// The code of the README's "Usage" section, kept here so that it is compiled
// with the library.
import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { Cache, CacheModule, HOUR, MINUTE } from "../lib";

const cache = Cache();

export const Temporal = cache.temporal({ ttl: 10 * MINUTE });
export const Persistent = cache.persistent({ required: true });
export const Bust = cache.bust();

export const user = cache.key<[id: string]>("user");
export const feed = cache.key<[userId: string, page: number]>("feed");
export const config = cache.key("config"); // no identity: one entry

export interface RenameDto {
  id: string;
  name: string;
}

@Injectable()
export class Db {
  async loadConfig() {
    return { theme: "light" };
  }
  async findUser(id: string) {
    return { id };
  }
  async loadFeed(userId: string, page: number, fresh: boolean) {
    return { userId, page, fresh };
  }
  async rename(_dto: RenameDto) {}
}

@Controller()
export class AppController {
  constructor(private readonly db: Db) {}

  // Persistent: one value, filled at startup, kept until it is refreshed or busted.
  @Get("/config")
  @Persistent({ key: config, refreshInterval: 3 * HOUR })
  async loadConfig() {
    return this.db.loadConfig();
  }

  // The parameters are the identity: one entry per id.
  @Get("/users/:id")
  @Temporal({ key: user })
  async findUser(@Param("id") id: string) {
    return this.db.findUser(id);
  }

  // A parameter that does not identify the entry: `by` says which values do.
  // Without ParseIntPipe, page would arrive as the string "2": another entry
  // than the one feed.bust("u", 2) addresses.
  @Get("/feed")
  @Temporal({ key: feed, by: (userId: string, page: number) => [userId, page] })
  async feed(
    @Query("userId") userId: string,
    @Query("page", ParseIntPipe) page: number,
    @Query("fresh") fresh: boolean
  ) {
    return this.db.loadFeed(userId, page, fresh);
  }

  // Busts the entry of the user that `dto` names, and every entry of the feed.
  @Put("/users")
  @Bust({ key: user, by: (dto: RenameDto) => [dto.id] })
  @Bust({ key: feed, all: true })
  async rename(@Body() dto: RenameDto) {
    await this.db.rename(dto);
  }

  // Busts every entry of the key.
  @Post("/users/reindex")
  @Bust({ key: user, all: true })
  async reindex() {}

  @Post("/config/reload")
  @Bust({ key: config })
  async reloadConfig() {}
}

// A direct bust, outside a decorator.
export const bustUser = async (id: string) => {
  await user.bust(id); // one entry
  await user.bustAll(); // every entry of the key
  await config.bust(); // a persistent key: busted and refilled
};

// String keys: the 2.0 form.
@Injectable()
export class StringKeyService {
  @Temporal({ key: "legacy_user", paramIndex: [0] })
  async find(id: string) {
    return { id };
  }

  @Bust({ key: "legacy_user", paramIndex: [0] })
  async rename(_id: string) {}
}

@Module({
  imports: [CacheModule],
  controllers: [AppController],
  providers: [Db, StringKeyService],
})
export class AppModule {}
